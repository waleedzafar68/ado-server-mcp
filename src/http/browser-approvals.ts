import { randomUUID } from 'node:crypto';
import express, { type Express } from 'express';
import { AdoError } from '../ado/errors.js';

type Decision = 'pending' | 'approved' | 'declined';

interface Review {
  id: string;
  secret: string;
  binding: string;
  question: string;
  expires: number;
  decision: Decision;
}

export class BrowserApprovals {
  private readonly reviews = new Map<string, Review>();
  private readonly secrets = new Map<string, Review>();
  constructor(private readonly now = Date.now) {}

  private remove(review: Review): void {
    this.reviews.delete(review.id);
    this.secrets.delete(review.secret);
  }

  start(binding: string, question: string): Review {
    for (const review of this.reviews.values()) if (review.expires <= this.now()) this.remove(review);
    if (this.reviews.size >= 2000) throw new AdoError('confirmation_required', 'Too many outstanding approvals. Try again in ten minutes.');
    const review: Review = { id: randomUUID(), secret: randomUUID(), binding, question, expires: this.now() + 600_000, decision: 'pending' };
    this.reviews.set(review.id, review);
    this.secrets.set(review.secret, review);
    return review;
  }

  pending(secret: string): Review | undefined {
    const review = this.secrets.get(secret);
    return review && review.expires > this.now() && review.decision === 'pending' ? review : undefined;
  }

  decide(secret: string, approve: boolean): boolean {
    const review = this.pending(secret);
    if (!review) return false;
    review.decision = approve ? 'approved' : 'declined';
    this.secrets.delete(secret);
    return true;
  }

  consume(id: string, binding: string): Decision | 'invalid' {
    const review = this.reviews.get(id);
    if (!review || review.binding !== binding || review.expires <= this.now()) return 'invalid';
    if (review.decision !== 'pending') this.remove(review);
    return review.decision;
  }
}

export function mountApprovalPage(app: Express, path: string, origin: string, approvals: BrowserApprovals): void {
  app.use(path, (_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" });
    next();
  });
  app.get(path, (_req, res) => res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Azure DevOps approval</title><main><h1>Approve this Azure DevOps action?</h1><p id="question" role="status">Loading request…</p><div id="choices" hidden><button id="approve">Approve</button> <button id="decline">Decline</button></div></main><script src="${path}/review.js"></script></html>`));
  app.get(path + '/review.js', (_req, res) => res.type('js').send(`
    let secret;
    const endpoint = location.pathname.replace(/\\/$/, '');
    const question = document.getElementById('question');
    const choices = document.getElementById('choices');
    async function submit(decision) {
      const activeSecret = secret;
      choices.hidden = true;
      try {
        const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret, decision }) });
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (activeSecret !== secret) return;
        question.textContent = result.message;
        choices.hidden = decision !== 'review';
      } catch { if (activeSecret === secret) question.textContent = 'Request unavailable. Reopen the original link to check it.'; }
    }
    document.getElementById('approve').onclick = () => submit('approve');
    document.getElementById('decline').onclick = () => submit('decline');
    function loadReview() {
      secret = location.hash.slice(1);
      history.replaceState(null, '', location.pathname);
      question.textContent = 'Loading request…';
      submit('review');
    }
    window.addEventListener('hashchange', loadReview);
    loadReview();
  `));
  app.post(path, express.json({ limit: '1kb' }), (req, res) => {
    if (req.get('origin') !== origin || !req.is('application/json')) { res.sendStatus(403); return; }
    const { secret, decision } = req.body ?? {};
    const review = typeof secret === 'string' && approvals.pending(secret);
    if (!review) { res.sendStatus(410); return; }
    if (decision === 'review') { res.json({ message: review.question }); return; }
    if (decision !== 'approve' && decision !== 'decline') { res.sendStatus(400); return; }
    approvals.decide(secret, decision === 'approve');
    res.json({ message: decision === 'approve' ? 'Approved. Return to the chat and say “approved” to run this action.' : 'Declined. No action will run.' });
  });
}
