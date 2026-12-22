import { ApiError } from '../core/errors.js';
import { query, row, rows, withTransaction } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import { hasPermission } from '../core/auth.js';
import { round2, type Ctx } from '../core/http.js';
import type { AuthContext } from '../core/types.js';
import { createActivity, createNotification } from './notify.js';

function assertPerm(auth: AuthContext, perm: string): void {
  if (!hasPermission(auth, perm)) throw ApiError.forbidden(`You do not have permission to perform this action (requires ${perm}).`);
}

export async function convertLead(auth: AuthContext, leadId: string, input: { title?: string; estimated_value?: number; owner_id?: string | null; create_company?: boolean }, c?: Ctx) {
  assertPerm(auth, 'crm.leads.update');
  assertPerm(auth, 'sales.opportunities.create');
  return withTransaction(async () => {
    const lead = await row<any>(`select * from leads where id = $1 and deleted_at is null for update`, [leadId]);
    if (!lead) throw ApiError.notFound('Lead');
    if (lead.converted_opportunity_id) throw ApiError.conflict('This lead has already been converted to an opportunity.', 'LEAD_ALREADY_CONVERTED');

    let companyId: string | null = lead.company_id ?? null;
    if (!companyId && input.create_company !== false) {
      const company = await row<any>(
        `insert into companies (name, email, phone, relationship_status, relationship_owner_id, source, notes, created_by)
         values ($1,$2,$3,'prospect',$4,$5,$6,$7) returning *`,
        [lead.title, lead.email ?? null, lead.phone ?? null, lead.owner_id ?? auth.userId, lead.source ?? null, `Created when converting lead ${lead.lead_number}.`, auth.userId],
      );
      companyId = company.id;
    }
    let contactId: string | null = lead.contact_id ?? null;
    if (!contactId && (lead.contact_name || lead.email || lead.phone)) {
      const parts = String(lead.contact_name ?? '').trim().split(/\s+/).filter(Boolean);
      const contact = await row<any>(
        `insert into contacts (first_name, last_name, email, phone, organisation_id, contact_type, source, relationship_status, owner_id, created_by)
         values ($1,$2,$3,$4,$5,'prospect',$6,'new',$7,$8) returning *`,
        [parts[0] || 'Lead', parts.slice(1).join(' ') || 'Contact', lead.email ?? null, lead.phone ?? null, companyId, lead.source ?? null, lead.owner_id ?? auth.userId, auth.userId],
      );
      contactId = contact.id;
    }

    const pipeline = await row<any>(`select * from pipelines where is_default = true order by created_at limit 1`);
    const firstStage = pipeline ? await row<any>(`select * from pipeline_stages where pipeline_id = $1 order by position asc limit 1`, [pipeline.id]) : null;
    const opp = await row<any>(
      `insert into opportunities (organisation_id, primary_contact_id, lead_id, pipeline_id, pipeline_stage_id, owner_id, title, description, service_category, estimated_value, currency, probability, pipeline_stage, status, expected_close_date, source, next_action, campaign_id, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'open',current_date + 30,$14,$15,$16,$17) returning *`,
      [
        companyId, contactId, lead.id, pipeline?.id ?? null, firstStage?.id ?? null, input.owner_id ?? lead.owner_id ?? auth.userId,
        input.title?.trim() || `${lead.title} — opportunity`, lead.notes ?? null, lead.service_interest ?? null,
        Number(input.estimated_value ?? lead.estimated_value ?? 0), lead.currency || 'ZAR', firstStage?.probability ?? 5,
        firstStage?.name ?? 'New opportunity', lead.source ?? null, 'Qualify the opportunity and prepare a quotation', lead.campaign_id ?? null, auth.userId,
      ],
    );
    const updatedLead = await row<any>(
      `update leads set status = 'Converted', converted_opportunity_id = $2, converted_at = now(), company_id = coalesce(company_id, $3), contact_id = coalesce(contact_id, $4) where id = $1 returning *`,
      [leadId, opp.id, companyId, contactId],
    );
    await createActivity({ activityType: 'conversion', subject: `Lead converted to opportunity`, description: `${lead.lead_number} converted to ${opp.opportunity_number} (${opp.title}).`, actorId: auth.userId, leadId, opportunityId: opp.id, companyId, contactId });
    await createNotification({ userId: opp.owner_id, fallbackRole: 'Sales Manager', category: 'sales', title: `New opportunity: ${opp.title}`, body: `Lead ${lead.lead_number} was converted. Estimated value ${opp.currency} ${Number(opp.estimated_value).toFixed(2)}.`, priority: 'high', relatedType: 'opportunity', relatedId: opp.id, actionUrl: '/app/sales/opportunities', createdBy: auth.userId });
    await writeAudit(c, { action: 'crm.leads.convert', entityType: 'leads', entityId: leadId, module: 'crm', summary: `Converted lead ${lead.lead_number} to opportunity ${opp.opportunity_number}`, before: { status: lead.status }, after: { opportunity_id: opp.id } });
    return { lead: updatedLead, opportunity: opp, company_id: companyId, contact_id: contactId };
  });
}

/** Transparent rules-based lead score (not an AI prediction). Every point has an explicit, auditable reason. */
export async function recalculateLeadScore(auth: AuthContext, leadId: string, c?: Ctx) {
  assertPerm(auth, 'crm.leads.update');
  return withTransaction(async () => {
    const lead = await row<any>(`select * from leads where id = $1 and deleted_at is null`, [leadId]);
    if (!lead) throw ApiError.notFound('Lead');
    const rules: Array<{ type: string; points: number; reason: string }> = [];
    if (lead.email) rules.push({ type: 'engagement', points: 15, reason: 'Email address available' });
    if (lead.phone) rules.push({ type: 'engagement', points: 15, reason: 'Phone number available' });
    if (lead.service_interest) rules.push({ type: 'service_interest', points: 20, reason: `Service interest recorded: ${lead.service_interest}` });
    if (Number(lead.estimated_value) > 0) rules.push({ type: 'budget', points: 20, reason: 'Estimated value recorded' });
    if (Number(lead.estimated_value) >= 50000) rules.push({ type: 'budget', points: 10, reason: 'Estimated value at or above 50,000' });
    if (lead.source) rules.push({ type: 'business_fit', points: 10, reason: `Source recorded: ${lead.source}` });
    if (lead.notes) rules.push({ type: 'purchase_readiness', points: 10, reason: 'Discovery notes captured' });
    const total = Math.min(100, rules.reduce((s, r) => s + r.points, 0));
    await query(`delete from lead_scores where lead_id = $1 and score_type = 'system'`, [leadId]);
    for (const r of rules) {
      await query(`insert into lead_scores (lead_id, score_type, points, reason, created_by) values ($1,$2,$3,$4,$5)`, [leadId, r.type, r.points, r.reason, auth.userId]);
    }
    const breakdown = { method: 'rules-based-v1', rules: rules.map((r) => ({ type: r.type, points: r.points, reason: r.reason })), total, calculated_at: new Date().toISOString() };
    const updated = await row<any>(`update leads set score = $2, score_breakdown = $3::jsonb where id = $1 returning *`, [leadId, total, JSON.stringify(breakdown)]);
    await writeAudit(c, { action: 'crm.leads.score', entityType: 'leads', entityId: leadId, module: 'crm', summary: `Recalculated rules-based score for lead ${lead.lead_number}: ${total}/100`, after: { score: total } });
    return { lead: updated, breakdown };
  });
}

export async function crmDashboard() {
  const leadStats = await rows<any>(`select status, count(*)::int as count, coalesce(sum(estimated_value),0) as value from leads where deleted_at is null group by status order by status`);
  const totalLeads = leadStats.reduce((s, r) => s + r.count, 0);
  const converted = Number(leadStats.find((r) => r.status === 'Converted')?.count ?? 0);
  const newThisMonth = await row<any>(`select count(*)::int as count from leads where deleted_at is null and created_at >= date_trunc('month', current_date)`);
  const clients = await row<any>(
    `select count(*) filter (where status not in ('former'))::int as active,
            count(*) filter (where status = 'at_risk')::int as at_risk,
            count(*) filter (where status = 'onboarding')::int as onboarding,
            count(*)::int as total
     from clients where deleted_at is null`,
  );
  const sources = await rows<any>(
    `select coalesce(source, 'Unknown') as source, count(*)::int as count, count(*) filter (where status = 'Converted')::int as converted
     from leads where deleted_at is null group by 1 order by count desc limit 8`,
  );
  const recentActivities = await rows<any>(
    `select a.id, a.activity_type, a.subject, a.occurred_at, a.due_at, a.completed_at, a.priority, u.full_name as assigned_name
     from activities a left join profiles u on u.id = a.assigned_to order by a.created_at desc limit 10`,
  );
  const followUpsDue = await rows<any>(
    `select l.id, l.title, l.lead_number, l.status, l.next_follow_up, l.owner_id, u.full_name as owner_name
     from leads l left join profiles u on u.id = l.owner_id
     where l.deleted_at is null and l.next_follow_up is not null and l.next_follow_up <= now() + interval '3 days'
       and l.status not in ('Converted','Disqualified','Archived') order by l.next_follow_up asc limit 10`,
  );
  return {
    leads: { total: totalLeads, byStatus: leadStats.map((r) => ({ status: r.status, count: r.count, value: Number(r.value) })), newThisMonth: Number(newThisMonth?.count ?? 0), conversionRate: totalLeads > 0 ? round2((converted / totalLeads) * 100) : null },
    clients: { active: Number(clients?.active ?? 0), atRisk: Number(clients?.at_risk ?? 0), onboarding: Number(clients?.onboarding ?? 0), total: Number(clients?.total ?? 0) },
    sources: sources.map((s) => ({ source: s.source, count: s.count, converted: s.converted })),
    recentActivities, followUpsDue,
  };
}
