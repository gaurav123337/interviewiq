/* P2: one approved posting, real SQL and fresh paired worker processes on a
 * single loopback portal. A historical scoped grant is synthetic fixture data
 * in the disposable DB, never inferred from approval or exercised on a real site. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { runWorkerFixture } from './process-fixture.mjs';
import { loadExactGreenhouse } from '../../supabase/functions/_shared/exactGreenhouse.ts';

export async function runExactOutcomeProof({ user, binding, actor, agent, query, quote, fixturePortal }) {
  const reviewId = '41', confirmedId = '42', interruptedId = '43', siblingId = '44', staleId = '45', revokedId = '46', noReceiptId = '47';
  const fixtureSimilarityKey = '["verified-match-v1","software","unspecified",["javascript"],"","remote",true]';
  const postedAt = new Date(Date.now() - 3600000).toISOString();
  const importPosting = async (id, title = 'Software Engineer') => {
    const url = `https://boards.greenhouse.io/fixture/jobs/${id}`;
    const { job } = await loadExactGreenhouse(url, async requested => {
      assert.equal(requested, `https://boards-api.greenhouse.io/v1/boards/fixture/jobs/${id}`);
      return Response.json({ id: Number(id), absolute_url: url, title, company_name: 'Fixture Co', location: { name: 'Remote' },
        content: '<p>Synthetic JavaScript role</p>', first_published: postedAt });
    });
    return query(`begin; select set_config('request.jwt.claim.role','service_role',true); set local role service_role;
      select public.service_apply_exact_import(${quote(user)},'fixture',${quote(id)},${quote(JSON.stringify(job))}::jsonb); commit;`);
  };
  const list = run => actor('tasks.list', { runId: run.id }).tasks;
  const onlyTask = run => { const rows = list(run); assert.equal(rows.length, 1); return rows[0]; };
  const approvedJobs = new Map(), reservedJobs = new Set();
  const approve = (posting, mode) => {
    const preview = actor('exact.preview', { postingId: posting.id, bindingId: binding });
    assert.equal(preview.state, 'shortlist', preview.reason); assert.equal(preview.needsExactSwitch, false);
    if (mode === 'auto') assert.equal(preview.autoAllowed, true, 'Queue approval cannot create submit permission');
    const args = { confirm: true, approvalId: randomUUID(), bindingId: binding, mode, postingId: posting.id, version: preview.version,
      profileRevision: preview.profileRevision, settingsRevision: preview.settingsRevision, answersRevision: preview.answersRevision };
    const run = actor('exact.queue', args).run;
    assert.equal(run.scope, 'exact'); assert.equal(run.mode, mode); assert.equal(run.task_count, 1);
    assert.equal(actor('exact.queue', args).run.id, run.id, 'Redelivery must not create a second run');
    const approved = onlyTask(run);
    approvedJobs.set(approved.id, approved.job.externalId);
    return { run, args, taskId: approved.id };
  };
  const expireLease = (id, status) => query(`update public.apply_tasks set lease_until=clock_timestamp()-interval '1 second'
    where id=${quote(id)} and user_id=${quote(user)} and status=${quote(status)};`);
  const ledger = id => query(`select coalesce(jsonb_agg(jsonb_build_object('status',r.status,'taskId',r.task_id,'evidence',r.evidence)),'[]'::jsonb)
    from public.apply_submission_reservations r join public.apply_tasks t on t.id=r.task_id
    where t.user_id=${quote(user)} and t.target_binding_id=${quote(binding)} and t.job->>'externalId'=${quote(id)};`);
  const offline = () => Object.assign(new Error('Synthetic loopback disconnect'), { code: 'FIXTURE_DISCONNECTED' });
  let loseClaim = false, loseProfile = false, loseFinish = false, droppedFinishes = 0;
  actor('exact.switch', { bindingId: binding, confirm: true });
  const sibling = await importPosting(siblingId);
  assert.equal(actor('exact.preview', { postingId: sibling.id, bindingId: binding }).state, 'shortlist');
  return runWorkerFixture({ mode: 'sql-exact', sqlBackend: {
    action(name, args) {
      if (name === 'profile.get' && loseProfile) { loseProfile = false; throw offline(); }
      if (name === 'submission.finish' && loseFinish) {
        assert.equal(args.outcome, 'unverified'); assert.equal(args.evidence, undefined);
        droppedFinishes++; throw offline();
      }
      const result = agent(name, args);
      if (name === 'submission.reserve') {
        const id = approvedJobs.get(args.taskId);
        assert(id && result.reservation.task_id === args.taskId && result.reservation.status === 'reserved');
        reservedJobs.add(id);
      }
      if (name === 'tasks.claim' && loseClaim && result.tasks.length) { loseClaim = false; throw offline(); }
      return result;
    },
    onPostingPost(id) {
      assert(reservedJobs.delete(id), 'Each POST needs a distinct, acknowledged SQL reservation for the same posting');
      return id === interruptedId || id === noReceiptId ? 'no-receipt' : 'receipt';
    },
    async exerciseRestarts({ runOnce, posts, events }) {
      const review = approve(await importPosting(reviewId), 'review');
      await runOnce();
      assert.equal(onlyTask(review.run).status, 'waiting_review'); assert.deepEqual(ledger(reviewId), []);
      assert.equal(posts.length, 0); assert(!events.some(event => event.action === 'browser.open'));

      const allowedPosting = await importPosting(confirmedId);
      assert.deepEqual(agent('learning.list').learning.grants, []);
      assert.equal(actor('exact.preview', { postingId: allowedPosting.id, bindingId: binding }).autoAllowed, false);
      assert.throws(() => actor('exact.queue', { ...review.args, postingId: allowedPosting.id, approvalId: randomUUID(), mode: 'auto' }), /scoped autonomy grant required/);
      // The fixture models an existing explicit scoped grant, not a production path to obtaining one.
      query(`insert into public.apply_match_grants(user_id,task_id,similarity_key,portal,profile_revision,settings_revision,granted_at,expires_at)
        values(${quote(user)},${quote(review.taskId)},${quote(fixtureSimilarityKey)},${quote(fixturePortal)},${review.args.profileRevision},${review.args.settingsRevision},now()-interval '1 second',now()+interval '1 day');`);
      const approved = approve(allowedPosting, 'auto');
      loseClaim = true; await runOnce(); // SQL issued the lease but the worker never received it.
      const disconnected = onlyTask(approved.run);
      assert.equal(disconnected.id, approved.taskId); assert.equal(disconnected.status, 'in_progress');
      assert.deepEqual(ledger(confirmedId), []); assert.equal(posts.length, 0);
      loseProfile = true; expireLease(approved.taskId, 'in_progress'); await runOnce();
      const claimedOffline = onlyTask(approved.run);
      assert.equal(claimedOffline.id, approved.taskId); assert.equal(claimedOffline.status, 'in_progress');
      assert(!loseProfile); assert.deepEqual(ledger(confirmedId), []); assert.equal(posts.length, 0);
      expireLease(approved.taskId, 'in_progress'); await runOnce();
      const confirmed = onlyTask(approved.run);
      assert.equal(confirmed.status, 'submitted', confirmed.reason); assert.equal(confirmed.id, approved.taskId);
      assert.equal(confirmed.evidence.kind, 'confirmation_page'); assert.equal(confirmed.evidence.url, `${confirmed.job.jobUrl}/thanks`);
      assert.deepEqual(ledger(confirmedId), [{ status: 'submitted', taskId: approved.taskId, evidence: confirmed.evidence }]);
      assert.deepEqual(posts.map(p => p.jobId), [confirmedId]);

      const interrupted = approve(await importPosting(interruptedId), 'auto');
      loseFinish = true; await runOnce(); loseFinish = false;
      const pending = onlyTask(interrupted.run);
      assert.equal(pending.status, 'submitting'); assert.equal(ledger(interruptedId)[0].status, 'reserved');
      assert(droppedFinishes > 0); assert.deepEqual(posts.map(p => p.jobId), [confirmedId, interruptedId]);
      expireLease(interrupted.taskId, 'submitting'); await runOnce();
      const uncertain = onlyTask(interrupted.run);
      assert.equal(uncertain.id, interrupted.taskId); assert.equal(uncertain.status, 'unverified'); assert.equal(uncertain.evidence, null);
      assert.deepEqual(ledger(interruptedId), [{ status: 'unverified', taskId: interrupted.taskId, evidence: null }]);

      const missing = approve(await importPosting(noReceiptId), 'auto');
      await runOnce();
      assert.equal(onlyTask(missing.run).status, 'unverified');
      assert.deepEqual(ledger(noReceiptId), [{ status: 'unverified', taskId: missing.taskId, evidence: null }]);
      const stale = approve(await importPosting(staleId), 'auto');
      const changed = await importPosting(staleId, 'Software Engineer II'); assert(changed.version > stale.args.version);
      assert.throws(() => actor('exact.queue', { ...stale.args, approvalId: randomUUID() }), /revision conflict/);
      assert.equal(onlyTask(stale.run).reason, 'exact_approval_stale');
      const revoked = approve(await importPosting(revokedId), 'auto');
      for (const grant of agent('learning.list').learning.grants.filter(g => !g.revokedAt)) actor('learning.revoke', { grantId: grant.id });
      await runOnce();
      assert.equal(onlyTask(revoked.run).status, 'waiting_review');
      for (const id of [reviewId, siblingId, staleId, revokedId]) assert.deepEqual(ledger(id), []);
      assert(!actor('tasks.list').tasks.some(t => t.job.externalId === siblingId));
      assert.deepEqual(events.filter(e => e.action === 'browser.open').map(e => e.jobId), [confirmedId, interruptedId, noReceiptId]);
      assert.deepEqual(posts.map(p => p.jobId), [confirmedId, interruptedId, noReceiptId], 'Never replay an ambiguous attempt on restart');
      return { reviewPosts: 0, confirmedPosts: 1, interruptedPosts: 1, noReceiptPosts: 1, replayPosts: 0, siblingVisits: 0, finalOutcomes: [confirmed.status, uncertain.status] };
    },
  } });
}
