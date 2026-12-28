const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');

const digest = text => text && createHash('sha256').update(text).digest('hex').slice(0, 20);
const Lane = { Plan: 'plan', Custom: 'byok' };
const Outcome = { Completed: 'completed', Rejected: 'rejected', Cancelled: 'cancelled' };

// One completed plan response costs two synthetic credits in this fixture.
// The loopback endpoint and SQLite are compared against the scenario's own
// expected counts, including traces shared across several subagent requests.
function observeLedger(model) {
  const { accountFor, used, get } = model.accounts;
  const entries = [];
  const queries = new Map();
  model.ledger = { entries, queries };
  model.observeRequest = (req, res, data, call) => {
    const plan = req.url.startsWith('/api/proxy/');
    const account = accountFor(req);
    const { traceparent } = req.headers;
    const [, trace, span] = /^00-([a-f0-9]{32})-([a-f0-9]{16})-[a-f0-9]{2}$/.exec(traceparent || '') || [];
    const serverId = randomUUID();
    const item = {
      lane: plan ? Lane.Plan : Lane.Custom, account, model: data.model, request: digest(serverId),
      validAuth: plan ? !!account : req.headers.authorization === 'Bearer workbench-test-only',
      options: data.lobsterai_options?.thinking?.level, effort: data.reasoning_effort ?? data.reasoning?.effort,
      trace: digest(trace), span: digest(span), turn: digest(req.headers['x-lobster-turn-id']),
      session: digest(req.headers['x-lobster-session-id']), user: digest(req.headers['x-lobster-user-message']),
    };
    entries.push(item);
    if (plan) res.setHeader('x-lobster-trace-id', serverId);
    res.once('close', () => {
      item.outcome = call.cancelled ? Outcome.Cancelled
        : res.statusCode === 200 ? Outcome.Completed : Outcome.Rejected;
      item.credits = plan && item.outcome === Outcome.Completed ? 2 : 0;
      if (account) used[account] += item.credits;
    });
    if (plan && trace) {
      get('/api/usage/llm-traces/' + trace, owner => {
        const rows = entries.filter(r => r.account === owner && r.trace === item.trace && r.credits > 0);
        queries.set(item.trace, (queries.get(item.trace) || 0) + 1);
        return {
          traceId: trace, billingScope: 'personal', requestCount: rows.length, failedRequestCount: 0,
          creditsUsed: rows.reduce((sum, r) => sum + r.credits, 0),
          uncachedInputTokens: rows.length * 100, outputTokens: rows.length * 8,
          models: [...new Set(rows.map(r => r.model))],
        };
      });
    }
  };
}

function reconcile(expected, entries, creditsUsed) {
  assert(expected.length > 0);
  assert.equal(entries.length, expected.length, 'request count');
  const unique = new Set();
  let credits = 0;
  for (const [index, want] of expected.entries()) {
    const actual = entries[index];
    assert(actual.validAuth && actual.request && !unique.has(actual.request), 'request identity ' + index);
    unique.add(actual.request);
    for (const key of ['lane', 'model', 'outcome', 'account', 'options', 'effort']) {
      assert.equal(actual[key], want[key], key + ' for request ' + index);
    }
    if (want.lane === Lane.Plan) {
      assert(want.account && want.session && want.trace && want.user, 'missing turn evidence');
      assert.equal(actual.turn, want.trace, 'turn');
      for (const key of ['trace', 'session', 'user']) assert.equal(actual[key], want[key], key + ' for request ' + index);
      const requestSpan = actual.trace + '/' + actual.span;
      assert(actual.span && !unique.has(requestSpan), 'trace span ' + index);
      unique.add(requestSpan);
    } else {
      assert.equal(want.lane, Lane.Custom);
      assert(!actual.session && !actual.user && !actual.turn, 'custom provider received plan usage headers');
    }
    const cost = want.lane === Lane.Plan && want.outcome === Outcome.Completed ? 2 : 0;
    assert.equal(actual.credits, cost, 'charge for request ' + index);
    credits += cost;
  }
  assert.equal(creditsUsed, credits, 'quota and ledger mismatch');
  return { requests: entries.length, charged: entries.filter(row => row.credits > 0).length, credits };
}

module.exports = { digest, Lane, Outcome, observeLedger, reconcile };
