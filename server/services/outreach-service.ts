import { ApiError } from '../core/errors.js';
import { query, row, rows, withTransaction } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import { hasPermission } from '../core/auth.js';
import type { Ctx } from '../core/http.js';
import type { AuthContext } from '../core/types.js';
import { env } from '../core/env.js';
import { sendEmail, textToHtml } from '../integrations/email.js';
import { sendWhatsApp, whatsappStatus } from '../integrations/whatsapp.js';
import { renderTemplate } from './automation-engine.js';
import { createNotification } from './notify.js';

function assertPerm(auth: AuthContext, perm: string): void {
  if (!hasPermission(auth, perm)) throw ApiError.forbidden(`You do not have permission to perform this action (requires ${perm}).`);
}

export async function isSuppressed(email?: string | null, phone?: string | null): Promise<{ suppressed: boolean; reason?: string }> {
  const e = email?.trim().toLowerCase();
  const p = phone?.replace(/[^\d+]/g, '');
  if (e) {
    const hit = await row<any>(`select reason from suppression_list where lower(email) = $1 limit 1`, [e]);
    if (hit) return { suppressed: true, reason: hit.reason || 'On suppression list' };
  }
  if (p) {
    const hit = await row<any>(`select reason from suppression_list where regexp_replace(coalesce(phone,''), '[^0-9+]', '', 'g') = $1 limit 1`, [p]);
    if (hit) return { suppressed: true, reason: hit.reason || 'On suppression list' };
  }
  return { suppressed: false };
}

export async function convertProspect(auth: AuthContext, prospectId: string, input: { estimated_value?: number }, c?: Ctx) {
  assertPerm(auth, 'outreach.prospects.update');
  assertPerm(auth, 'crm.leads.create');
  return withTransaction(async () => {
    const prospect = await row<any>(`select * from prospects where id = $1 and deleted_at is null for update`, [prospectId]);
    if (!prospect) throw ApiError.notFound('Prospect');
    if (prospect.converted_lead_id) throw ApiError.conflict('This prospect has already been converted to a lead.', 'PROSPECT_ALREADY_CONVERTED');
    if (prospect.status === 'do_not_contact') throw ApiError.conflict('Do-not-contact prospects cannot be converted.', 'PROSPECT_DO_NOT_CONTACT');
    let companyId = prospect.company_id ?? null;
    if (!companyId) {
      const company = await row<any>(
        `insert into companies (name, website, industry, city, relationship_status, relationship_owner_id, source, created_by)
         values ($1,$2,$3,$4,'prospect',$5,'Outreach',$6) returning id`,
        [prospect.company_name, prospect.website ?? null, prospect.industry ?? null, prospect.location ?? null, prospect.assigned_to ?? auth.userId, auth.userId],
      );
      companyId = company.id;
    }
    let contactId: string | null = null;
    if (prospect.contact_person || prospect.email || prospect.phone) {
      const parts = String(prospect.contact_person ?? '').trim().split(/\s+/).filter(Boolean);
      const contact = await row<any>(
        `insert into contacts (first_name, last_name, email, phone, whatsapp, job_title, organisation_id, contact_type, source, relationship_status, owner_id, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,'prospect','Outreach','new',$8,$9) returning id`,
        [parts[0] || 'Prospect', parts.slice(1).join(' ') || 'Contact', prospect.email ?? null, prospect.phone ?? null, prospect.whatsapp ?? null, prospect.job_title ?? null, companyId, prospect.assigned_to ?? auth.userId, auth.userId],
      );
      contactId = contact.id;
    }
    const lead = await row<any>(
      `insert into leads (title, contact_id, company_id, contact_name, email, phone, source_id, source, status, service_interest, estimated_value, currency, owner_id, notes, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,'Outreach','New',$8,$9,$10,$11,$12,$13) returning *`,
      [
        `${prospect.company_name} — ${prospect.potential_services || 'Enquiry'}`, contactId, companyId, prospect.contact_person ?? null, prospect.email ?? null, prospect.phone ?? null,
        prospect.source_id ?? null, prospect.potential_services ?? null, Number(input.estimated_value ?? 0), env('DEFAULT_CURRENCY', 'ZAR'), prospect.assigned_to ?? auth.userId,
        `Converted from prospect ${prospect.prospect_number}. Research notes:\n${prospect.research_notes ?? ''}\nIdentified opportunities: ${prospect.identified_opportunities ?? ''}`.trim(), auth.userId,
      ],
    );
    const updated = await row<any>(`update prospects set converted_lead_id = $2, company_id = coalesce(company_id, $3), status = 'qualified' where id = $1 returning *`, [prospectId, lead.id, companyId]);
    await writeAudit(c, { action: 'outreach.prospects.convert', entityType: 'prospects', entityId: prospectId, module: 'outreach', summary: `Converted prospect ${prospect.prospect_number} to lead ${lead.lead_number}`, after: { lead_id: lead.id } });
    return { prospect: updated, lead, company_id: companyId, contact_id: contactId };
  });
}

async function findProspectContact(prospect: any) {
  let contact: any = null;
  if (prospect.company_id) {
    contact = await row<any>(
      `select c.* from contacts c join companies co on co.id = c.organisation_id
       where c.organisation_id = $1 and c.deleted_at is null order by c.created_at asc limit 1`,
      [prospect.company_id],
    );
  }
  return contact;
}

export async function prepareOutreachMessage(auth: AuthContext, input: { prospect_id: string; campaign_id?: string | null; sequence_id?: string | null; step_id?: string | null; channel?: string; subject?: string | null; body?: string | null; template_id?: string | null }, c?: Ctx) {
  assertPerm(auth, 'outreach.messages.create');
  return withTransaction(async () => {
    const prospect = await row<any>(`select * from prospects where id = $1 and deleted_at is null`, [input.prospect_id]);
    if (!prospect) throw ApiError.notFound('Prospect');
    if (prospect.status === 'do_not_contact') throw ApiError.conflict('This prospect is marked do-not-contact.', 'PROSPECT_DO_NOT_CONTACT');
    let step: any = null;
    if (input.step_id) {
      step = await row<any>(`select * from outreach_steps where id = $1`, [input.step_id]);
      if (!step) throw ApiError.validation('The selected sequence step does not exist.', [{ field: 'step_id', message: 'Step not found.' }]);
    }
    const channel = input.channel || step?.channel || 'email';
    if (!['email', 'whatsapp', 'linkedin', 'phone', 'sms'].includes(channel)) throw ApiError.validation('Unsupported channel.', [{ field: 'channel', message: 'Choose email, whatsapp, linkedin, phone or sms.' }]);
    const recipient = channel === 'email' ? prospect.email : channel === 'whatsapp' ? (prospect.whatsapp || prospect.phone) : (channel === 'phone' ? prospect.phone : null);
    if (channel === 'email' && !recipient) throw ApiError.validation('This prospect has no email address.', [{ field: 'recipient', message: 'Add an email to the prospect first.' }]);
    if (channel === 'whatsapp' && !recipient) throw ApiError.validation('This prospect has no WhatsApp/phone number.', [{ field: 'recipient', message: 'Add a phone number to the prospect first.' }]);
    const contact = await findProspectContact(prospect);
    const variables: Record<string, unknown> = {
      first_name: (prospect.contact_person || 'there').split(' ')[0], full_name: prospect.contact_person, company_name: prospect.company_name,
      job_title: prospect.job_title, service_offering: '', sender_name: env('EMAIL_FROM_NAME', 'Re-EL Branding & Technologies'),
      contact_first_name: (contact?.first_name || (prospect.contact_person || 'there').split(' ')[0]), contact_company_name: prospect.company_name,
    };
    let template: any = null;
    if (input.template_id) template = await row<any>(`select * from message_templates where id = $1`, [input.template_id]);
    else if (step?.message_template_id) template = await row<any>(`select * from message_templates where id = $1`, [step.message_template_id]);
    else if (input.campaign_id) {
      const camp = await row<any>(`select message_template_id from outreach_campaigns where id = $1`, [input.campaign_id]);
      if (camp?.message_template_id) template = await row<any>(`select * from message_templates where id = $1`, [camp.message_template_id]);
    }
    const subject = renderTemplate(input.subject ?? step?.subject ?? template?.subject ?? 'A quick idea for {{company_name}}', variables);
    const body = renderTemplate(input.body ?? step?.body ?? template?.body ?? '', variables);
    if (!body.trim()) throw ApiError.validation('Message body cannot be empty.', [{ field: 'body', message: 'Enter a message body or choose a template.' }]);
    const msg = await row<any>(
      `insert into outreach_messages (campaign_id, prospect_id, sequence_id, step_id, channel, recipient, subject, body, status, prepared_by, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,'prepared',$9,$9) returning *`,
      [input.campaign_id ?? step?.sequence_id ?? null, prospect.id, input.sequence_id ?? step?.sequence_id ?? null, input.step_id ?? null, channel, recipient, channel === 'email' || channel === 'whatsapp' ? subject : input.subject ?? null, body, auth.userId],
    );
    // campaign_id may be a sequence id when only step was supplied — normalise to the sequence's campaign.
    if (msg.sequence_id) {
      const seq = await row<any>(`select campaign_id from outreach_sequences where id = $1`, [msg.sequence_id]);
      if (seq?.campaign_id && msg.campaign_id !== seq.campaign_id) await query(`update outreach_messages set campaign_id = $2 where id = $1`, [msg.id, seq.campaign_id]);
    }
    await query(`insert into outreach_events (campaign_id, prospect_id, message_id, event_type, metadata, occurred_at) values ($1,$2,$3,'prepared',$4::jsonb,now())`, [msg.campaign_id ?? null, prospect.id, msg.id, JSON.stringify({ channel, by: auth.email })]);
    await writeAudit(c, { action: 'outreach.messages.prepare', entityType: 'outreach_messages', entityId: msg.id, module: 'outreach', summary: `Prepared ${channel} outreach message for ${prospect.company_name}`, after: msg });
    return msg;
  });
}

export async function approveOutreachMessage(auth: AuthContext, id: string, c?: Ctx) {
  assertPerm(auth, 'outreach.messages.update');
  const msg = await row<any>(`select * from outreach_messages where id = $1`, [id]);
  if (!msg) throw ApiError.notFound('Outreach message');
  if (!['draft', 'prepared'].includes(msg.status)) throw ApiError.conflict(`This message is ${msg.status} and cannot be approved again.`, 'MESSAGE_NOT_APPROVABLE');
  if (['linkedin', 'phone', 'sms'].includes(msg.channel) && msg.channel !== 'sms') {
    throw ApiError.badRequest('MANUAL_CHANNEL', `The ${msg.channel} channel is not integrated. Use the approved script manually and log the outcome.`);
  }
  const updated = await row<any>(`update outreach_messages set status = 'queued', approved_by = $2, approved_at = now() where id = $1 returning *`, [id, auth.userId]);
  await writeAudit(c, { action: 'outreach.messages.approve', entityType: 'outreach_messages', entityId: id, module: 'outreach', summary: `Approved outreach message to ${msg.recipient}`, before: { status: msg.status }, after: { status: 'queued' } });
  return updated;
}

export async function sendOutreachMessage(auth: AuthContext, id: string, c?: Ctx) {
  assertPerm(auth, 'outreach.messages.send');
  const msg = await row<any>(`select * from outreach_messages where id = $1`, [id]);
  if (!msg) throw ApiError.notFound('Outreach message');
  if (msg.status !== 'queued') throw ApiError.badRequest('MESSAGE_NOT_APPROVED', 'Only approved (queued) messages can be sent. Approve the message first.');
  if (!msg.approved_by) throw ApiError.badRequest('MESSAGE_NOT_APPROVED', 'A human must approve this message before it is sent.');
  const prospect = await row<any>(`select * from prospects where id = $1`, [msg.prospect_id]);
  const sup = await isSuppressed(msg.channel === 'email' ? msg.recipient : null, msg.channel === 'whatsapp' ? msg.recipient : null);
  const contact = prospect ? await findProspectContact(prospect) : null;

  try {
    let provider: string;
    let providerMessageId: string;
    if (msg.channel === 'email') {
      if (contact?.consent_status === 'withdrawn' || contact?.relationship_status === 'do_not_contact') throw new ApiError(422, 'CONTACT_OPTED_OUT', 'This contact has withdrawn consent or is marked do-not-contact.');
      if (sup.suppressed) throw new ApiError(422, 'RECIPIENT_SUPPRESSED', `Recipient is on the suppression list: ${sup.reason}`);
      const result = await sendEmail({ to: msg.recipient, subject: msg.subject || 'Message from Re-EL Branding & Technologies', text: msg.body, html: textToHtml(msg.body) });
      provider = result.provider;
      providerMessageId = result.providerMessageId;
    } else if (msg.channel === 'whatsapp') {
      if (sup.suppressed) throw new ApiError(422, 'RECIPIENT_SUPPRESSED', `Recipient is on the suppression list: ${sup.reason}`);
      const result = await sendWhatsApp({ to: msg.recipient, body: msg.body });
      provider = result.provider;
      providerMessageId = result.providerMessageId;
    } else {
      throw new ApiError(422, 'CHANNEL_NOT_INTEGRATED', `The ${msg.channel} channel has no external provider integration. Mark the outcome manually via "record reply".`);
    }
    const updated = await row<any>(
      `update outreach_messages set status = 'sent', provider = $2, provider_message_id = $3, sent_at = now(), error = null where id = $1 returning *`,
      [id, provider, providerMessageId],
    );
    await query(`insert into outreach_events (campaign_id, prospect_id, message_id, event_type, metadata, occurred_at) values ($1,$2,$3,'sent',$4::jsonb,now())`, [msg.campaign_id ?? null, msg.prospect_id, id, JSON.stringify({ provider, provider_message_id: providerMessageId })]);
    await query(
      `insert into communication_logs (channel, direction, subject, summary, related_type, related_id, contact_id, company_id, occurred_at, status, provider, provider_message_id, created_by)
       values ($1,'outbound',$2,$3,'outreach_prospect',$4,$5,$6,now(),'sent',$7,$8,$9)`,
      [msg.channel === 'whatsapp' ? 'whatsapp' : 'email', msg.subject, `Outreach message to ${msg.recipient} (${msg.channel})`, msg.prospect_id, contact?.id ?? null, prospect?.company_id ?? null, provider, providerMessageId, auth.userId],
    );
    if (prospect && ['new', 'researching', 'qualified'].includes(prospect.status)) {
      await query(`update prospects set status = 'contacted' where id = $1`, [prospect.id]);
    }
    await query(`update outreach_campaign_members set status = coalesce(status, 'contacted') where campaign_id = $1 and prospect_id = $2`, [msg.campaign_id, msg.prospect_id]).catch(() => null);
    await writeAudit(c, { action: 'outreach.messages.send', entityType: 'outreach_messages', entityId: id, module: 'outreach', summary: `Sent ${msg.channel} outreach message to ${msg.recipient} via ${provider}`, after: { provider, provider_message_id: providerMessageId } });
    return updated;
  } catch (err) {
    const message = (err as Error).message;
    await query(`update outreach_messages set status = 'failed', error = $2 where id = $1 and status = 'queued'`, [id, message]).catch(() => null);
    await query(`insert into outreach_events (campaign_id, prospect_id, message_id, event_type, metadata, occurred_at) values ($1,$2,$3,'failed',$4::jsonb,now())`, [msg.campaign_id ?? null, msg.prospect_id, id, JSON.stringify({ error: message })]).catch(() => null);
    await writeAudit(c, { action: 'outreach.messages.send_failed', entityType: 'outreach_messages', entityId: id, module: 'outreach', summary: `Outreach message to ${msg.recipient} was not sent: ${message}` });
    throw err;
  }
}

export async function recordOutreachEvent(auth: AuthContext, id: string, input: { event_type: string; notes?: string }, c?: Ctx) {
  assertPerm(auth, 'outreach.messages.update');
  const allowed = ['replied', 'positive_reply', 'negative_reply', 'bounced', 'opted_out', 'meeting_booked', 'converted'];
  if (!allowed.includes(input.event_type)) throw ApiError.validation('Unsupported event type.', [{ field: 'event_type', message: `Choose one of: ${allowed.join(', ')}.` }]);
  const msg = await row<any>(`select * from outreach_messages where id = $1`, [id]);
  if (!msg) throw ApiError.notFound('Outreach message');
  const prospect = await row<any>(`select * from prospects where id = $1`, [msg.prospect_id]);
  await withTransaction(async () => {
    await query(`insert into outreach_events (campaign_id, prospect_id, message_id, event_type, metadata, occurred_at) values ($1,$2,$3,$4,$5::jsonb,now())`, [msg.campaign_id ?? null, msg.prospect_id, id, input.event_type, JSON.stringify({ notes: input.notes ?? null, recorded_by: auth.email })]);
    const stopOnReply = input.event_type === 'replied' || input.event_type === 'positive_reply' || input.event_type === 'negative_reply';
    if (stopOnReply || input.event_type === 'bounced') {
      await query(`update outreach_messages set status = 'replied' where id = $1 and status = 'sent'`, [id]);
    }
    if (prospect) {
      const newStatus = input.event_type === 'opted_out' ? 'do_not_contact'
        : ['replied', 'positive_reply', 'negative_reply'].includes(input.event_type) ? 'responded'
        : input.event_type === 'meeting_booked' ? 'meeting_booked' : prospect.status;
      await query(`update prospects set status = $2 where id = $1`, [prospect.id, newStatus]);
      if (input.event_type === 'opted_out') {
        const email = prospect.email?.toLowerCase() || null;
        if (email) {
          const existing = await row(`select id from suppression_list where lower(email) = $1`, [email]);
          if (!existing) await query(`insert into suppression_list (email, phone, reason, source, created_by) values ($1,$2,'Opted out during outreach','outreach',$3)`, [email, prospect.phone ?? null, auth.userId]);
        }
        await query(`update outreach_campaigns set status = 'paused' where id = $1 and status = 'active'`, [msg.campaign_id ?? '']).catch(() => null);
      }
      if (input.event_type === 'positive_reply' || input.event_type === 'meeting_booked') {
        await createNotification({ userId: prospect.assigned_to, fallbackRole: 'Sales Manager', category: 'outreach', title: `Positive reply from ${prospect.company_name}`, body: `${prospect.contact_person ?? 'A prospect'} responded (${input.event_type.replace('_', ' ')}). Sequence stopped — follow up now.`, priority: 'high', relatedType: 'prospect', relatedId: prospect.id, actionUrl: '/app/outreach/prospects', createdBy: auth.userId });
      }
    }
  });
  await writeAudit(c, { action: 'outreach.messages.event', entityType: 'outreach_messages', entityId: id, module: 'outreach', summary: `Recorded outreach event "${input.event_type}" for message to ${msg.recipient}` });
  return row<any>(`select * from outreach_messages where id = $1`, [id]);
}

export async function outreachDashboard() {
  const prospects = await rows<any>(`select status, count(*)::int as count from prospects where deleted_at is null group by 1 order by 1`);
  const messages = await rows<any>(`select status, count(*)::int as count from outreach_messages group by 1 order by 1`);
  const events = await rows<any>(`select event_type, count(*)::int as count from outreach_events group by 1 order by count desc`);
  const campaigns = await row<any>(`select count(*) filter (where status = 'active')::int as active, count(*)::int as total from outreach_campaigns where deleted_at is null`);
  const suppressed = await row<any>(`select count(*)::int as count from suppression_list`);
  const followUps = await row<any>(`select count(*) filter (where status in ('pending','open') and due_at < now())::int as overdue, count(*) filter (where status in ('pending','open'))::int as open from follow_ups`);
  const recent = await rows<any>(
    `select e.id, e.event_type, e.occurred_at, p.company_name, p.contact_person from outreach_events e left join prospects p on p.id = e.prospect_id order by e.occurred_at desc limit 12`,
  );
  return {
    prospects: prospects.map((p) => ({ status: p.status, count: p.count })), totalProspects: prospects.reduce((s, p) => s + p.count, 0),
    messages: messages.map((m) => ({ status: m.status, count: m.count })), events: events.map((e) => ({ event_type: e.event_type, count: e.count })),
    campaigns: { active: Number(campaigns?.active ?? 0), total: Number(campaigns?.total ?? 0) }, suppressed: Number(suppressed?.count ?? 0),
    followUps: { overdue: Number(followUps?.overdue ?? 0), open: Number(followUps?.open ?? 0) }, recentEvents: recent,
    whatsapp: whatsappStatus(),
    note: 'Delivery, open and reply statistics come only from recorded provider events. No open/click tracking is simulated.',
  };
}
