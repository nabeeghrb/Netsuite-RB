/**
 * @NApiVersion 2.1
 * @NScriptType UserEventScript
 * @NModuleScope SameAccount
 *
 * Support Case – auto-assign Company/Contact from sender email (CREATE only).
 *
 * 1) Exact match: active contact on an active customer whose email = sender email.
 *    If that email sits on more than one customer, the case is left alone (ambiguous).
 * 2) Domain fallback: active contacts whose email ENDS WITH "@domain".
 *    Assigns only if every match belongs to one customer. Contact is NOT set,
 *    because the sender is not one of the matched contacts.
 *
 * Optional script parameters (fall back to the constants below):
 *   custscript_rb_case_anon_customer  (integer) – Anonymous Customer internal id
 */
define(['N/query', 'N/runtime', 'N/log'], (query, runtime, log) => {
  const DEFAULT_ANONYMOUS_CUSTOMER_ID = 28480;
  const SENDER_EMAIL_FIELD_ID = 'email';

  // Never domain-match our own domain (internal forwards, reps emailing support)
  const INTERNAL_DOMAINS = new Set(['royalbag.com']);

  const PUBLIC_EMAIL_DOMAINS = new Set([
    // Google / Microsoft / Yahoo / Apple / AOL
    'gmail.com', 'googlemail.com',
    'hotmail.com', 'hotmail.co.uk', 'outlook.com', 'live.com', 'live.ca', 'msn.com',
    'yahoo.com', 'yahoo.co.uk', 'yahoo.ca', 'ymail.com', 'rocketmail.com',
    'aol.com', 'aim.com',
    'icloud.com', 'me.com', 'mac.com',
    // Privacy / other webmail
    'proton.me', 'protonmail.com', 'pm.me', 'zoho.com', 'mail.com', 'gmx.com', 'gmx.net',
    'yandex.com', 'yandex.ru', 'fastmail.com', 'hey.com', 'qq.com',
    // US ISPs (common with small wholesale buyers)
    'comcast.net', 'att.net', 'sbcglobal.net', 'bellsouth.net', 'verizon.net',
    'optonline.net', 'optimum.net', 'charter.net', 'spectrum.net', 'cox.net',
    'earthlink.net', 'roadrunner.com', 'twc.com', 'frontier.com', 'windstream.net',
    'juno.com', 'netzero.net', 'centurylink.net', 'q.com'
  ]);

  const EMAIL_RE = /[a-z0-9._%+'-]+@([a-z0-9-]+\.)+[a-z]{2,}/i;
  const DOMAIN_RE = /^([a-z0-9-]+\.)+[a-z]{2,}$/;

  function beforeSubmit(context) {
    if (context.type !== context.UserEventType.CREATE) return;

    const rec = context.newRecord;
    const anonId = getAnonymousCustomerId();

    try {
      const companyId = Number(rec.getValue({ fieldId: 'company' })) || null;
      if (companyId && companyId !== anonId) return; // already has a real customer

      const senderEmail = extractEmail(rec.getValue({ fieldId: SENDER_EMAIL_FIELD_ID }));
      if (!senderEmail) return;

      const domain = senderEmail.slice(senderEmail.lastIndexOf('@') + 1);

      // 1) Exact match
      const exact = findByExactEmail(senderEmail, anonId);
      if (exact.status === 'MATCH') {
        rec.setValue({ fieldId: 'company', value: exact.customerId });
        rec.setValue({ fieldId: 'contact', value: exact.contactId });
        return logResult('EXACT_EMAIL', domain, exact.customerId);
      }
      if (exact.status === 'AMBIGUOUS') {
        return logResult('EXACT_AMBIGUOUS', domain, null, exact.customerIds);
      }

      // 2) Domain fallback
      if (!DOMAIN_RE.test(domain)) return logResult('SKIP_BAD_DOMAIN', domain);
      if (PUBLIC_EMAIL_DOMAINS.has(domain)) return logResult('SKIP_PUBLIC_DOMAIN', domain);
      if (INTERNAL_DOMAINS.has(domain)) return logResult('SKIP_INTERNAL_DOMAIN', domain);

      const byDomain = findByDomain(domain, anonId);
      if (byDomain.status === 'MATCH') {
        rec.setValue({ fieldId: 'company', value: byDomain.customerId });
        // Contact deliberately left blank: sender is a new person at a known customer.
        return logResult('DOMAIN', domain, byDomain.customerId);
      }
      return logResult(byDomain.status === 'AMBIGUOUS' ? 'DOMAIN_AMBIGUOUS' : 'NONE',
        domain, null, byDomain.customerIds);
    } catch (e) {
      // Never block case creation (email capture) because of this script
      log.error({ title: 'Case auto-assign failed', details: e });
    }
  }

  // ---------- lookups ----------

  function findByExactEmail(email, anonId) {
    const rows = query.runSuiteQL({
      query: `
        SELECT c.id AS contactid, c.company AS customerid
        FROM contact c
        JOIN customer cu ON cu.id = c.company
        WHERE c.isinactive = 'F'
          AND cu.isinactive = 'F'
          AND c.company <> ?
          AND LOWER(c.email) = ?
        ORDER BY c.id`,
      params: [anonId, email]
    }).asMappedResults();

    if (!rows.length) return { status: 'NONE' };

    const customerIds = unique(rows.map(r => Number(r.customerid)));
    if (customerIds.length > 1) return { status: 'AMBIGUOUS', customerIds };

    return {
      status: 'MATCH',
      customerId: customerIds[0],
      contactId: Number(rows[0].contactid) // lowest id = oldest contact, deterministic
    };
  }

  function findByDomain(domain, anonId) {
    // LIKE '%@domain' is anchored at the end, so "@acme.co" will not match "@acme.com".
    // GROUP BY returns one row per customer instead of every contact.
    const rows = query.runSuiteQL({
      query: `
        SELECT c.company AS customerid
        FROM contact c
        JOIN customer cu ON cu.id = c.company
        WHERE c.isinactive = 'F'
          AND cu.isinactive = 'F'
          AND c.company <> ?
          AND LOWER(c.email) LIKE ?
        GROUP BY c.company`,
      params: [anonId, '%@' + domain]
    }).asMappedResults();

    if (!rows.length) return { status: 'NONE' };

    const customerIds = rows.map(r => Number(r.customerid));
    if (customerIds.length > 1) return { status: 'AMBIGUOUS', customerIds: customerIds.slice(0, 10) };

    return { status: 'MATCH', customerId: customerIds[0] };
  }

  // ---------- helpers ----------

  function getAnonymousCustomerId() {
    const p = Number(runtime.getCurrentScript().getParameter({ name: 'custscript_rb_case_anon_customer' }));
    return p || DEFAULT_ANONYMOUS_CUSTOMER_ID;
  }

  // Handles plain addresses and "Name <addr@x.com>" forms
  function extractEmail(v) {
    if (!v) return '';
    const m = String(v).match(EMAIL_RE);
    return m ? m[0].trim().toLowerCase() : '';
  }

  function unique(arr) {
    return Array.from(new Set(arr));
  }

  // One log line per case. Logs the domain only, not the full sender address.
  function logResult(method, domain, customerId, candidates) {
    log.audit('Case auto-assign', { method, domain, customerId: customerId || null, candidates: candidates || null });
  }

  return { beforeSubmit };
});
