// CutCRM (asked 2026-12-16): the developer's activities in their company CRM, an ASP.NET Boilerplate API. Found by
// reading the CutCrm-Frontend code (read-only): sign in with POST /api/TokenAuth/Authenticate and an Abp-TenantId
// header; open activities assigned to you from Activity/GetAll?AssignedToUserId=&ActivityStatus=0 (0 open, 1 done);
// "@Name" mentions in an activity's notes arrive as notifications of type "activitycomment" whose sourceId is the
// activity; an activity is completed with Activity/Update and activityStatus 1 (the CRM's own checkbox sends the whole
// activity back, project stages included: left out, they'd be cleared).
// The login lives in the macOS Keychain (service dev.devos.cutcrm, account = the email); the token only in memory.
import { execFileSync } from 'node:child_process';
import type { Adapter, Item } from '../ingest.ts';

export type CutCrmConfig = { base: string; keychain?: string; types?: string[]; mentions?: boolean };

const login = (service: string) => {
  const meta = execFileSync('/usr/bin/security', ['find-generic-password', '-s', service], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const email = meta.match(/"acct"<blob>="([^"]+)"/)?.[1];
  const password = execFileSync('/usr/bin/security', ['find-generic-password', '-s', service, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\n$/, '');
  if (!email || !password) throw new Error(`no CutCRM login in the Keychain (${service})`);
  return { email, password };
};

/** ABP wraps answers as {result, success, error}: the result, or the server's own error message. */
async function call(base: string, path: string, o: { method?: string; body?: unknown; token?: string; tenant?: number } = {}) {
  const r = await fetch(new URL(path, base), {
    method: o.method ?? 'GET', signal: AbortSignal.timeout(30_000),
    headers: { 'content-type': 'application/json', ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.tenant ? { 'Abp-TenantId': String(o.tenant) } : {}) },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
  const text = await r.text(); let j: any; try { j = JSON.parse(text); } catch { j = text; }
  if (!r.ok || (j && j.success === false)) {
    const e = new Error(`CutCRM ${o.method ?? 'GET'} ${path.split('?')[0]}: ${r.status} ${j?.error?.details ?? j?.error?.message ?? String(text).slice(0, 160)}`);
    (e as any).status = r.status; throw e;
  }
  return j && typeof j === 'object' && '__abp' in j ? j.result : j;
}

const clean = (html: string | null | undefined) => String(html ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\n{3,}/g, '\n\n').trim();

export function cutcrm(cfg: CutCrmConfig): Adapter {
  const service = cfg.keychain ?? 'dev.devos.cutcrm';
  let session: { token: string; tenant: number; userId: number; until: number } | null = null;

  async function signIn() {
    if (session && Date.now() < session.until) return session;
    const { email, password } = login(service);
    const names: string[] = (await call(cfg.base, `/api/services/app/Account/GetTenantsByEmail?EmailAddress=${encodeURIComponent(email)}`)).tenancyNames ?? [];
    if (!names.length) throw new Error(`CutCRM knows no organization for ${email}`);
    const tenant = (await call(cfg.base, '/api/services/app/Account/IsTenantAvailable', { method: 'POST', body: { tenancyName: names[0] } })).tenantId;
    const a = await call(cfg.base, '/api/TokenAuth/Authenticate', { method: 'POST', tenant, body: { userNameOrEmailAddress: email, password, rememberClient: false } });
    session = { token: a.accessToken, tenant, userId: a.userId, until: Date.now() + Math.max(60, (a.expireInSeconds ?? 3600) - 300) * 1000 };
    return session;
  }
  /** A call with the session; signed in again once if the token was refused. */
  async function api(path: string, o: { method?: string; body?: unknown } = {}) {
    const s = await signIn();
    try { return await call(cfg.base, path, { ...o, token: s.token, tenant: s.tenant }); }
    catch (e) { if ((e as any).status !== 401) throw e; session = null; const t = await signIn(); return call(cfg.base, path, { ...o, token: t.token, tenant: t.tenant }); }
  }

  async function comments(id: string): Promise<string> {
    const p = await api(`/api/services/app/ActivityComment/GetListByActivityId?activityId=${id}&SkipCount=0&MaxResultCount=100`);
    const lines: string[] = [];
    const add = (c: any, depth: number) => { lines.push(`${'  '.repeat(depth)}${c.creatorDisplayName ?? 'Someone'} (${String(c.creationTime ?? '').slice(0, 10)}): ${clean(c.content)}`); for (const r of c.replies ?? []) add(r, depth + 1); };
    for (const c of [...(p?.items ?? [])].reverse()) add(c, 0);
    return lines.join('\n');
  }

  async function item(a: any, why: 'assigned' | 'mentioned'): Promise<Item> {
    return {
      externalId: a.id, title: a.title ?? '(no title)', description: clean(a.description), type: a.activityType ?? null,
      contact: a.contactName ?? null, by: a.assignedByFullName ?? null,
      // The CRM moves an overdue activity's date to today every day; the deadline you set is originalDueDate.
      deadline: a.originalDueDate ?? a.date ?? null, open: a.activityStatus !== 1,
      notes: a.commentCount > 0 ? await comments(a.id).catch(() => '') : '', why,
    };
  }

  return {
    async pull() {
      const s = await signIn();
      const out = new Map<string, Item>();
      for (let skip = 0; ; skip += 100) {
        const page = await api(`/api/services/app/Activity/GetAll?AssignedToUserId=${s.userId}&ActivityStatus=0&SkipCount=${skip}&MaxResultCount=100`);
        for (const a of page.items ?? []) if (!cfg.types?.length || cfg.types.includes(a.activityType)) out.set(a.id, await item(a, 'assigned'));
        if (!page.items?.length || skip + 100 >= (page.totalCount ?? 0)) break;
      }
      if (cfg.mentions !== false) {   // "@Name" in an activity's notes, read or not (listing doesn't mark them read)
        for (const read of [false, true]) {
          const n = await api(`/api/notifications?type=activitycomment&read=${read}&pageSize=100`);
          for (const x of n?.items ?? []) {
            if (!x.sourceId || out.has(x.sourceId)) continue;
            const a = await api(`/api/services/app/Activity/Get?Id=${x.sourceId}`).catch(() => null);
            if (a && a.activityStatus !== 1) out.set(a.id, await item(a, 'mentioned'));
          }
        }
      }
      return [...out.values()];
    },

    /** Mark it completed in the CRM, sending the activity back as it is with status 1 (what the CRM's checkbox does). */
    async markDone(externalId: string) {
      const a = await api(`/api/services/app/Activity/Get?Id=${externalId}`);
      if (a.activityStatus === 1) return;
      await api('/api/services/app/Activity/Update', { method: 'PUT', body: {
        id: a.id, title: a.title ?? '', description: a.description ?? '', activityTypeId: a.activityTypeId, duration: a.duration ?? '',
        colour: a.colour ?? '', date: a.date ?? null, activityStatus: 1, contactId: a.contactId ?? null, callCampaignId: a.callCampaignId ?? null,
        remindMeThroughSms: !!a.remindMeThroughSms, remindMeByEmail: !!a.remindMeByEmail,
        sendSmsNotificationToLead: !!a.sendSmsNotificationToLead, sendEmailNotificationToLead: !!a.sendEmailNotificationToLead,
        activityUsers: (a.activityUsers ?? []).map((u: any) => ({ userId: u.userId })),
        projectStageIds: (a.projectStages ?? []).map((p: any) => p.lookupId),
      } });
    },
  };
}
