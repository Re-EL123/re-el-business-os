import {
  AlertTriangle, ArrowRight, BarChart3, Bell, Bot, Boxes, Briefcase, Building2, Calendar, Check, CheckCircle2,
  ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleX, ClipboardList, Clock, Command, Copy, CreditCard,
  Database, Download, ExternalLink, Eye, FileText, Filter, FolderKanban, FolderOpen, Globe, HardDrive, Inbox, Info,
  KeyRound, LayoutDashboard, LifeBuoy, Link, ListChecks, Loader2, Lock, LogIn, LogOut, Mail, Megaphone, Menu,
  MessageSquare, MoreHorizontal, PanelLeft, Pencil, Phone, Play, Plug, Plus, Receipt, RefreshCw, Save, ScrollText,
  Search, Send, Server, Settings, ShieldCheck, Sparkles, Target, Ticket, Trash2, TrendingUp, Upload, UserCog, UserRound,
  Users, Wallet, Workflow, X, Zap,
} from 'lucide';

const ICONS = {
  AlertTriangle, ArrowRight, BarChart3, Bell, Bot, Boxes, Briefcase, Building2, Calendar, Check, CheckCircle2,
  ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleX, ClipboardList, Clock, Command, Copy, CreditCard,
  Database, Download, ExternalLink, Eye, FileText, Filter, FolderKanban, FolderOpen, Globe, HardDrive, Inbox, Info,
  KeyRound, LayoutDashboard, LifeBuoy, Link, ListChecks, Loader2, Lock, LogIn, LogOut, Mail, Megaphone, Menu,
  MessageSquare, MoreHorizontal, PanelLeft, Pencil, Phone, Play, Plug, Plus, Receipt, RefreshCw, Save, ScrollText,
  Search, Send, Server, Settings, ShieldCheck, Sparkles, Target, Ticket, Trash2, TrendingUp, Upload, UserCog, UserRound,
  Users, Wallet, Workflow, X, Zap,
};

/** Replace every <i data-lucide="..."> in the document with its inline SVG. */
export function refreshIcons(root = document) {
  for (const el of root.querySelectorAll('i[data-lucide]')) {
    const name = el.getAttribute('data-lucide');
    const key = String(name).replace(/(^|-)(\w)/g, (_, __, ch) => ch.toUpperCase());
    const icon = ICONS[key];
    if (!icon) continue;
    const [tag, attrs, children] = icon;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries({ ...attrs, 'data-lucide': name })) svg.setAttribute(k, v);
    for (const [childTag, childAttrs] of children) {
      const child = document.createElementNS('http://www.w3.org/2000/svg', childTag);
      for (const [k, v] of Object.entries(childAttrs)) child.setAttribute(k, v);
      svg.appendChild(child);
    }
    el.replaceWith(svg);
  }
}

export function icon(name, cls = '') {
  return `<i data-lucide="${name}"${cls ? ` class="${cls}"` : ''}></i>`;
}

/** Watch the DOM and (re)render Lucide icons inside dynamically inserted content. */
export function autoRefreshIcons() {
  if (typeof MutationObserver === 'undefined') return;
  let scheduled = false;
  const observer = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      refreshIcons();
    });
  });
  observer.observe(document.body, { childList: true, subtree: true });
}
