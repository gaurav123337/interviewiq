# Verified autonomous auto-apply

## What is being changed

The new workflow is **job-first**: collect permitted public postings, match them against confirmed preferences and skills, queue jobs for a selected paired machine, inspect each form, resolve verified answers, and submit only where permitted with confirmation evidence.

The web app no longer needs Telegram to start that pipeline. Telegram is an optional outcome channel. The older owner-only Run command stays explicitly labelled as legacy; it still requires its own installed listener and session profile.

## One-time setup

In **Jobs → Your personal agent**, select **Set up on Windows** and open the installer. It installs a background companion, including Node and Chromium, for the current Windows account. No Git, npm, administrator access, or terminal commands are needed. The companion opens InterviewIQ in the default browser. Sign in to the account that should own the device, check that the code matches the Windows window, and select **Connect and start companion**. There is no code to copy or paste. If sign-in takes you away from Jobs, return to the approval tab before the request expires.

The companion stores the device token in Windows Credential Manager. Installing or pairing a device does not authorize a job application. Use **Start → InterviewIQ Companion** for later starts, or opt in to starting it at Windows sign-in during installation. The notification-area icon lets you stop it without revoking the pairing. For a revoked binding, stop the previous worker and open **InterviewIQ Companion (Repair)**; the approved replacement starts with fresh portal sessions.

**Release:** The development workflow produces an unsigned test installer, not a public download. The signed release workflow verifies the launcher, installer and uninstaller, tests the same installer on clean Windows 10 and 11 machines, and publishes release evidence. Jobs offers a download only when the frontend build verifies that evidence, the approved publisher and the immutable release asset. A URL alone does not enable the button. See the [Windows companion release runbook](windows-companion-release.md) for configuration and release-owner prerequisites.

## Greenhouse EU: exact review, never automatic submission

In **Jobs → Application setup → Review one exact posting**, paste a public `job-boards.eu.greenhouse.io` posting or its `my.greenhouse.io/jobs/<board>/<id>` recommendation link. The dashboard link supplies only the board and posting ID. InterviewIQ reads the public Greenhouse API, preserves the provider’s verified regional URL and publication date, and shows the match or the reason it needs review. **Add job from a link** can prefill the same exact-review form without fetching or queueing the job.

Only a separate, eligible **Review only** approval creates a task. Use **View exact job** to open the original yourself. **Open exact job on local agent** is a separate link handoff for a current exact review task on a compatible, online paired Windows computer. Neither opening path fills a form, submits an application, or records confirmation. US site grants do not unlock EU submission; an older companion can still be used with the ordinary browser-link fallback.

**EU rollout order:** Apply `20261210090000_greenhouse_eu_manual_review.sql` after the P2 schema. If it reports conflicting existing feed identities, reconcile those rows before retrying rather than overwriting them. Deploy the matching `import-job` and `jobs-fetch` functions, then the web build. Preview and browser-link review do not require a new installer. The optional PC handoff requires an updated, capable installed companion; a web deployment does not update existing installations or authorize an application.

Country evidence is conservative: a posting may receive a country only from the provider's explicit field or from an exact board-office match whose parent chain is attested by Greenhouse. Missing, ambiguous or contradictory office data stays unknown; a city name alone is never promoted to a country. A preview or shortlist entry that stops before skill scoring shows **Not scored**, not 0%, and a stale-date preview rejection states the posting age against the saved limit.

## Private manual capture for Naukri and LinkedIn

In **Jobs → Application setup → Private manual capture for Naukri or LinkedIn**, paste one direct `linkedin.com/jobs/view/<id>` or `naukri.com/job-listings-…-<id>` link and enter the details you see on the original site (title and employer are required; location, country, description, date and remote are optional). The capture is private to the account that entered it and is stored in `apply_manual_captures`. InterviewIQ never fetches the gated portal for a capture: `import-job` and the browser import path refuse to read direct Naukri/LinkedIn posting URLs and send you to this form instead. Tracking attributes are stripped from the stored link; no cookies, credentials or session data are used.

Saved captures are labelled **User-provided · unverified** and remain separate from the public feed. **Preview match** materialises the capture into a manual-only exact snapshot and reuses the same matcher and revision checks as every other exact review: missing country, salary or date stays unknown and does not pass a hard filter, and a pre-scoring rejection shows **Not scored**, not 0%. Re-saving the same posting updates the existing capture in place (a material edit bumps its version) and never creates a duplicate capture or task.

Only an explicit **Review only** approval creates a task, and it requires switching the selected computer to exact postings first. A manual capture can never be auto-submitted, leased to the worker, reserved, granted autonomy, or opened through the local-agent handoff; the task timeline shows **Ready for manual review** and the original posting link so you apply yourself. **Add job from a link** routes a direct Naukri/LinkedIn posting URL to the same capture form without fetching it.

**Rollout order:** Apply `20261220090000_manual_gated_review.sql` after `20261216090000_match_explanations.sql`, then deploy `import-job` and the web build. The migration patches the installed dispatchers with guarded anchors and aborts if any anchor is missing, so replay it only against the matching schema. No new companion installer is required.

## Manual fallback and application preferences

The following commands are for developers and systems without the Windows installer.

1. On the computer that will process jobs, install the repo dependencies with Node 22. Install Chromium once, then start the companion:

   ```bash
   npm run apply:setup
   npm run apply:companion
   ```

2. Sign in and open **Jobs → Application setup**. If the terminal prompts for a code, create one under **Your personal agent** and paste it into that terminal, not chat. Select **Refresh agents** and choose the paired computer. New pairings store the credential in Windows Credential Manager, macOS Keychain, or Linux Secret Service. Existing local binding files remain readable for compatibility.
3. Import your **own** saved profile/resume as a draft, or enter facts manually. Review and confirm them; extracted drafts are never automatically verified.
4. Approve the exact base resume text. The worker does not add experience or skills from a job description.
5. Set roles, locations/countries, company exclusions, salary/currency rules, matching threshold, application caps and quiet hours. Automation and automatic submission are explicit opt-ins.
6. Sign in through the companion’s browser when prompted. Ordinary Chrome login and another binding’s sessions are not assumed.

**Restarting:** Run `npm run apply:companion` again on an already paired computer; do not generate another code just because the worker was offline. If the website lists that binding as revoked, run `npm run apply:companion -- --repair` and use a fresh code. The new binding has its own browser session. Stop any existing worker for this binding before starting the companion; it does not install autostart or manage an existing scheduled task.

**Troubleshooting:** **Check this computer** probes only a read-only loopback endpoint. Your browser may ask for local-network permission. Denying it does not change pairing or stop an already-running worker. Check **Application setup** for the authenticated worker heartbeat. Manual `npm run apply:pair` and `npm run apply:agent -- --agent-config "<external-binding-config>"` still work; `--once` on the worker performs a single poll cycle.

## Ask once, with context

New required questions appear in an Action needed inbox. Confirm the answer and its reuse scope. Equivalent valid questions reuse it automatically; different countries, currencies, employers, options or meanings do not.

Examples:
- Work authorization and sponsorship are distinct country-specific facts.
- Current versus expected salary and their currency/period are not interchangeable.
- Experience in a particular skill requires that declared skill-specific experience—not total career duration.
- User corrections/profile revisions invalidate stale plans and answers.
- New legal terms require explicit application-specific confirmation; they are never blanket checked. A declined required consent blocks submission.
- Optional sensitive demographics are not inferred.

Unknown facts pause only the affected job. Other eligible jobs continue. Confirmation can resume the paused job without re-asking equivalent questions, but no uncertain submit attempt is automatically replayed.

Passwords and cookies remain in that binding's local browser profile. Sign-in/check commands select a persisted eligible job for the chosen agent, so a worker restart does not depend on remembered tabs. A portal sign-in command is not permission to submit or to review a different application.

Human-only questions use **Open question for human review** to open the exact linked application in a bounded local review window. The worker never answers those questions, clicks Submit in that window, or treats closing the window as proof of an application. Independent eligible portals can continue while a human sign-in/review is pending; the same portal waits to avoid competing with the human session.

## Existing profile-only portals

Naukri/Instahyre in-place application paths require a verified browser account and a fresh explicit confirmation that the portal's saved profile/resume matches your exact approved resume. Each portal has its own scope and account identity; approving one cannot authorize another. The confirmation expires (at most30days), and editing the base resume invalidates it.

The worker must observe the pinned Apply control, correct account and no unresolved required form questions. If it cannot establish those conditions, it requests review instead of guessing. This confirmation is not permission to bypass portal restrictions.

## Discovery and support boundaries

Known keyless Greenhouse, Lever and Ashby feeds are collected without candidate details, cookies or provider credentials. New boards discovered from public feed URLs are owner-private pending sources, not automatic global permissions. Unsupported/new sites remain collection or review-only until a tested adapter supports them.

A high JD-match score cannot invent eligibility or authorize a forbidden submit path. LinkedIn remains review-only. CAPTCHA, OAuth/OTP, account challenges, new attestations and unsupported controls remain legitimate human stops.

## Truthful status and retry

- Run and task IDs are separate from browser tabs. Progress comes from persisted task states.
- Agent offline/login needed/answer needed/unsupported/review/unverified are shown separately.
- A reserved attempt is persisted **before** the submit click.
- A crash or ambiguous post-click acknowledgement produces unverified status and requires reconciliation; it does not retry Apply blindly.
- Confirmed results keep their original event timestamps. Notification failure does not change the application outcome or rerun it.
- Leases, binding identity, profile/answer/settings revisions, cancellation and budgets are rechecked before submission.

On Windows, keep the binding's external state/config location short enough for Chromium file uploads. A deeply nested custom temporary/state root can let a file input appear populated while multipart upload fails; the worker must leave that attempt unverified, not infer success. Local fixtures use short disposable temp roots. An unverified application is never retried automatically merely because a path or environment was corrected.

## Verification and rollout

Implementation uses pure resolver/adapter tests, real local synthetic worker/browser fixtures, disposable PostgreSQL ownership/lease/reservation proofs and frontend fixtures. A green website test alone does not establish real logged-in portal success.

No production migration, actual portal login, existing runner restart, schedule installation, Telegram message or real application is part of local testing. These require the applicable separate approval. Keep implemented, locally verified, deployed and live-verified status distinct.
