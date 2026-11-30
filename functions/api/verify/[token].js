// GET /api/verify/:token
// Validates the one-time email token, creates a session cookie, and redirects
// the owner to step 4 of the claim flow.

export async function onRequestGet(context) {
  const { params, env, request } = context;
  const { token } = params;

  const now = new Date().toISOString();

  const row = await env.DB.prepare(
    `SELECT t.token, t.claim_id, t.expires_at, t.used_at,
            p.company_number, p.company_name, p.full_name, p.job_title, p.email, p.area, p.linkedin_url
     FROM tokens t
     JOIN pending_claims p ON p.id = t.claim_id
     WHERE t.token = ?`
  ).bind(token).first();

  if (!row) {
    return errorPage('This link is not valid. It may have already been used or never existed.');
  }
  if (row.used_at) {
    return errorPage('This link has already been used. Return to the claim page to get a new one.');
  }
  if (row.expires_at < now) {
    return errorPage('This link has expired — it is only valid for 30 minutes. Return to the claim page to get a new one.');
  }

  await env.DB.prepare(`UPDATE tokens SET used_at = ? WHERE token = ?`).bind(now, token).run();
  await env.DB.prepare(`UPDATE pending_claims SET verified_at = ? WHERE id = ?`).bind(now, row.claim_id).run();

  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

  await env.DB.prepare(
    `INSERT INTO sessions (id, claim_id, expires_at) VALUES (?, ?, ?)`
  ).bind(sessionId, row.claim_id, expiresAt).run();

  // Notify admin — non-fatal but awaited so errors appear in function logs
  if (env.RESEND_API_KEY && env.ADMIN_SECRET && env.ADMIN_EMAIL) {
    try {
      const origin = new URL(request.url).origin;
      const approveUrl = `${origin}/api/admin/decide?id=${row.claim_id}&action=approve&key=${encodeURIComponent(env.ADMIN_SECRET)}`;
      const rejectUrl = `${origin}/api/admin/decide?id=${row.claim_id}&action=reject&key=${encodeURIComponent(env.ADMIN_SECRET)}`;
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: 'Good Business Pays <onboarding@resend.dev>',
          to: [env.ADMIN_EMAIL],
          subject: `New claim: ${row.company_name}`,
          html: adminNotificationHtml(row, approveUrl, rejectUrl, origin),
        }),
      });
      if (!r.ok) console.error('Admin notification failed:', r.status, await r.text());
    } catch (e) {
      console.error('Admin notification error:', e);
    }
  } else {
    console.error('Admin notification skipped — missing env vars:', {
      hasResendKey: !!env.RESEND_API_KEY,
      hasAdminSecret: !!env.ADMIN_SECRET,
      hasAdminEmail: !!env.ADMIN_EMAIL,
    });
  }

  const redirectUrl = `/claim/?n=${encodeURIComponent(row.company_number)}&verified=1`;
  const maxAge = 30 * 24 * 60 * 60;

  return new Response(null, {
    status: 302,
    headers: {
      Location: redirectUrl,
      'Set-Cookie': `__Secure-gbp_session=${sessionId}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`,
    },
  });
}

function adminNotificationHtml(claim, approveUrl, rejectUrl, origin) {
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const profileUrl = `${origin}/company/${esc(claim.company_number)}/`;
  return `<!doctype html>
<html><head><meta charset="utf-8"></head>
<body style="font-family:Arial,sans-serif;color:#013825;max-width:600px;margin:0 auto;padding:32px 16px;">
<img src="${esc(origin)}/static/design-system/logos/gbp-mark-green.png" alt="Good Business Pays" width="48" height="48">
<h1 style="font-size:22px;margin:24px 0 4px;">New claim received</h1>
<p style="margin:0 0 24px;font-size:15px;color:#4b6258;">Someone has verified their email to claim a company profile.</p>

<table style="width:100%;border-collapse:collapse;font-size:15px;margin:0 0 28px;">
  <tr><td style="padding:8px 12px;background:#f5f7f5;width:140px;font-weight:600;">Company</td>
      <td style="padding:8px 12px;background:#f5f7f5;"><a href="${profileUrl}" style="color:#013825;">${esc(claim.company_name)}</a></td></tr>
  <tr><td style="padding:8px 12px;font-weight:600;">Name</td>
      <td style="padding:8px 12px;">${esc(claim.full_name)}</td></tr>
  <tr><td style="padding:8px 12px;background:#f5f7f5;font-weight:600;">Job title</td>
      <td style="padding:8px 12px;background:#f5f7f5;">${esc(claim.job_title)}</td></tr>
  <tr><td style="padding:8px 12px;font-weight:600;">Email</td>
      <td style="padding:8px 12px;">${esc(claim.email)}</td></tr>
  <tr><td style="padding:8px 12px;background:#f5f7f5;font-weight:600;">Area</td>
      <td style="padding:8px 12px;background:#f5f7f5;">${esc(claim.area)}</td></tr>
  ${claim.linkedin_url ? `<tr><td style="padding:8px 12px;font-weight:600;">LinkedIn</td>
      <td style="padding:8px 12px;"><a href="${esc(claim.linkedin_url)}" style="color:#013825;">${esc(claim.linkedin_url)}</a></td></tr>` : ''}
</table>

<a href="${esc(approveUrl)}" style="display:inline-block;padding:14px 28px;background:#013825;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;border-radius:999px;margin-right:12px;">Approve claim</a>
<a href="${esc(rejectUrl)}" style="display:inline-block;padding:13px 28px;background:#ffffff;color:#013825;text-decoration:none;font-weight:700;font-size:15px;border-radius:999px;border:2px solid #013825;">Reject claim</a>

<p style="margin:28px 0 0;font-size:13px;color:#4b6258;">These buttons change the claim status immediately. Clicking Approve makes the company profile live.</p>
</body></html>`;
}

function errorPage(message) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return new Response(
    `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8">
<title>Link not valid — Good Business Pays</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/static/design-system/fonts.css">
<link rel="stylesheet" href="/static/design-system/tokens.css">
<link rel="stylesheet" href="/static/design-system/components.css">
<link rel="stylesheet" href="/static/design-system/layout.css">
</head><body>
<div style="max-width:560px;margin:64px auto;padding:0 24px;font-family:var(--font-sans,Arial,sans-serif);">
<h1 style="font-size:28px;color:#013825;">Link not valid</h1>
<p style="font-size:16px;line-height:24px;">${esc(message)}</p>
<a href="/for-companies/" style="display:inline-block;margin-top:16px;font-weight:600;color:#013825;text-decoration:underline;">Go to the claim page</a>
</div></body></html>`,
    { status: 400, headers: { 'Content-Type': 'text/html;charset=UTF-8' } }
  );
}
