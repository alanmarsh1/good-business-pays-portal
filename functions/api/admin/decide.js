// GET /api/admin/decide?id=CLAIM_ID&action=approve|reject&key=ADMIN_SECRET
// One-click approve/reject from admin notification email.

export async function onRequestGet(context) {
  const { env, request } = context;
  const url = new URL(request.url);
  const id = Number(url.searchParams.get('id'));
  const action = url.searchParams.get('action');
  const key = url.searchParams.get('key');

  if (!env.ADMIN_SECRET || key !== env.ADMIN_SECRET) {
    return page('Not authorised', '<p>This link is not valid.</p>', 403);
  }
  if (!id || !['approve', 'reject'].includes(action)) {
    return page('Invalid request', '<p>Missing or invalid parameters.</p>', 400);
  }

  const now = new Date().toISOString();
  const claim = await env.DB.prepare(
    `SELECT id, company_number, company_name, full_name, email, approved_at, rejected_at
     FROM pending_claims WHERE id = ?`
  ).bind(id).first();

  if (!claim) return page('Not found', '<p>Claim not found.</p>', 404);

  if (claim.approved_at) {
    return page('Already approved', `<p>The claim for <strong>${esc(claim.company_name)}</strong> was already approved.</p>`);
  }
  if (claim.rejected_at) {
    return page('Already rejected', `<p>The claim for <strong>${esc(claim.company_name)}</strong> was already rejected.</p>`);
  }

  if (action === 'approve') {
    await env.DB.prepare(`UPDATE pending_claims SET approved_at = ? WHERE id = ?`).bind(now, id).run();
    await env.DB.prepare(
      `UPDATE profiles SET approved_at = ? WHERE company_number = ? AND approved_at IS NULL`
    ).bind(now, claim.company_number).run();
    await env.DB.prepare(
      `UPDATE period_comments SET approved_at = ? WHERE company_number = ? AND approved_at IS NULL`
    ).bind(now, claim.company_number).run();
    await env.DB.prepare(
      `INSERT INTO admin_log (action, company_number, claim_id, performed_at) VALUES ('approve_claim', ?, ?, ?)`
    ).bind(claim.company_number, id, now).run();
    return page('Claim approved ✓', `<p>Claim for <strong>${esc(claim.company_name)}</strong> by ${esc(claim.full_name)} (${esc(claim.email)}) has been approved.</p>`);
  } else {
    await env.DB.prepare(`UPDATE pending_claims SET rejected_at = ? WHERE id = ?`).bind(now, id).run();
    await env.DB.prepare(
      `INSERT INTO admin_log (action, claim_id, performed_at) VALUES ('reject_claim', ?, ?)`
    ).bind(id, now).run();
    return page('Claim rejected', `<p>Claim for <strong>${esc(claim.company_name)}</strong> by ${esc(claim.full_name)} has been rejected.</p>`);
  }
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function page(title, body, status = 200) {
  return new Response(
    `<!doctype html><html lang="en-GB">
<head><meta charset="utf-8"><title>${esc(title)} — Good Business Pays</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{font-family:Arial,sans-serif;color:#013825;max-width:560px;margin:64px auto;padding:0 24px;}
h1{font-size:24px;margin:0 0 16px;}p{font-size:16px;line-height:24px;margin:0;}
</style>
</head>
<body><h1>${esc(title)}</h1>${body}</body></html>`,
    { status, headers: { 'Content-Type': 'text/html;charset=UTF-8' } }
  );
}
