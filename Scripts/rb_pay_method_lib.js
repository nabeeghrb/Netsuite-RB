/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 *
 * Royal Bag - Shared logic for the invoice "Paid by" field (custbody_rb_pay_method).
 *
 * Rebuilds the label from scratch from everything applied to the invoice:
 *   Customer Payment                        -> that payment's method
 *   Deposit Application -> Customer Deposit -> the deposit's method
 *   Credit Memo                              -> "Credit Memo"
 *
 * Labels:
 *   Card    -> "Credit Card ending in 1234" (or just "Credit Card" when no masked number is stored)
 *   Check   -> "Check #10452"
 *   Other   -> payment method name, e.g. "ACH", "Wire", "Cash"
 *
 * Built for volume: one payment applied to 100+ invoices is looked up in a few batched
 * queries, each payment/deposit is read once, and only invoices whose value changes are saved.
 * syncInvoices() stops early when governance runs low and returns the invoices it didn't reach.
 *
 * Used by rb_ue_payment_method_to_invoice.js, rb_mr_invoice_pay_method_sync.js and the
 * auto-invoice Map/Reduce. Keep this file in the same File Cabinet folder as those scripts.
 */
define(['N/record', 'N/query', 'N/runtime', 'N/log'], (record, query, runtime, log) => {

    const INVOICE_FIELD = 'custbody_rb_pay_method';
    const BATCH_SIZE = 500; // ids per SuiteQL IN (...) list

    /**
     * Customer-friendly payment method names for the invoice.
     * Key = method name in NetSuite (case-insensitive), value = what prints on the invoice.
     */
    const METHOD_DISPLAY_NAMES = {
        'credit card (external)': 'Credit Card'
    };

    const cleanName = (name) => {
        const trimmed = String(name || '').trim();
        return METHOD_DISPLAY_NAMES[trimmed.toLowerCase()] || trimmed;
    };

    const safeText = (rec, fieldId) => {
        try { return String(rec.getText({ fieldId }) || ''); } catch (e) { return ''; }
    };
    const safeValue = (rec, fieldId) => {
        try { return String(rec.getValue({ fieldId }) || ''); } catch (e) { return ''; }
    };

    /** Builds the label for one Customer Payment or Customer Deposit record. */
    const labelFromRecord = (rec) => {
        const method   = cleanName(safeText(rec, 'paymentmethod'));
        const option   = cleanName(safeText(rec, 'paymentoption'));
        const ccMasked = safeValue(rec, 'ccnumber');
        const checkNum = safeValue(rec, 'checknum').trim();

        // 1) Card (or other instrument with a masked number) -> brand + last 4
        for (const src of [option, ccMasked]) {
            const m = src.match(/(\d{4})\D*$/);
            if (m) {
                let brand = method || option.replace(/[\d*•xX#\-\s]+$/, '').replace(/ending in$/i, '').trim();
                if (!brand) brand = 'Card';
                return `${brand} ending in ${m[1]}`;
            }
        }

        // 2) Check -> check number
        if (checkNum && (!method || /check|cheque/i.test(method))) {
            return `Check #${checkNum}`;
        }

        // 3) Anything else -> method name
        return method || option || '';
    };

    // ---------- helpers ----------

    const toIds = (list) => [...new Set((list || [])
        .map((v) => parseInt(v, 10))
        .filter((n) => Number.isInteger(n) && n > 0))];

    const chunk = (arr, size) => {
        const out = [];
        for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
        return out;
    };

    /** Runs a query once per batch of ids. ids are integers, so inlining them is safe. */
    const queryByIds = (ids, buildSql) => {
        const rows = [];
        chunk(ids, BATCH_SIZE).forEach((batch) => {
            const sql = buildSql(batch.join(','));
            rows.push(...query.runSuiteQL({ query: sql }).asMappedResults());
        });
        return rows;
    };

    const remainingUsage = () => runtime.getCurrentScript().getRemainingUsage();

    // ---------- batched lookups ----------

    /** { invoiceId: [ {key, type, id} or {key, fixedLabel} ] } in a few queries for any number of invoices. */
    const getSourcesForInvoices = (invoiceIds) => {
        const byInvoice = {};
        invoiceIds.forEach((id) => { byInvoice[id] = []; });

        const direct = queryByIds(invoiceIds, (list) => `
            SELECT DISTINCT l.previousdoc AS invoice_id, t.id AS source_id, t.type AS source_type
              FROM nexttransactionlinelink l
              JOIN transaction t ON t.id = l.nextdoc
             WHERE l.previousdoc IN (${list})
               AND t.type IN ('CustPymt', 'DepAppl', 'CustCred')`);

        // A deposit application carries no method itself; map each one to its deposit(s).
        const depApplIds = toIds(direct.filter((r) => r.source_type === 'DepAppl').map((r) => r.source_id));
        const depositsByAppl = {};
        if (depApplIds.length) {
            queryByIds(depApplIds, (list) => `
                SELECT DISTINCT l.nextdoc AS appl_id, t.id AS deposit_id
                  FROM previoustransactionlinelink l
                  JOIN transaction t ON t.id = l.previousdoc
                 WHERE l.nextdoc IN (${list}) AND t.type = 'CustDep'`)
                .forEach((r) => {
                    (depositsByAppl[r.appl_id] = depositsByAppl[r.appl_id] || []).push(r.deposit_id);
                });
        }

        direct
            .sort((a, b) => a.source_id - b.source_id)
            .forEach((r) => {
                const list = byInvoice[r.invoice_id];
                if (!list) return;
                if (r.source_type === 'CustPymt') {
                    list.push({ key: `pay:${r.source_id}`, type: record.Type.CUSTOMER_PAYMENT, id: r.source_id });
                } else if (r.source_type === 'CustCred') {
                    list.push({ key: 'credit', fixedLabel: 'Credit Memo' });
                } else {
                    (depositsByAppl[r.source_id] || []).forEach((depId) =>
                        list.push({ key: `dep:${depId}`, type: record.Type.CUSTOMER_DEPOSIT, id: depId }));
                }
            });
        return byInvoice;
    };

    /** { invoiceId: current field value } in one query per 500 invoices. */
    const getCurrentValues = (invoiceIds) => {
        const values = {};
        queryByIds(invoiceIds, (list) => `
            SELECT t.id, t.${INVOICE_FIELD} AS val
              FROM transaction t
             WHERE t.id IN (${list})`)
            .forEach((r) => { values[r.id] = r.val || ''; });
        return values;
    };

    /** Label for a list of sources; each payment/deposit is loaded at most once per run. */
    const buildLabel = (sources, labelCache) => {
        const labels = [];
        sources.forEach((src) => {
            if (!(src.key in labelCache)) {
                let label = src.fixedLabel || '';
                if (!label) {
                    try {
                        label = labelFromRecord(record.load({ type: src.type, id: src.id }));
                    } catch (e) {
                        log.error({ title: `Could not read ${src.type} ${src.id}`, details: e });
                    }
                }
                labelCache[src.key] = label;
            }
            const label = labelCache[src.key];
            if (label && !labels.includes(label)) labels.push(label);
        });
        return labels.join(', ');
    };

    // ---------- public ----------

    /**
     * Recalculates the field on many invoices at once.
     * options.minUsage: stop when remaining governance drops below this (0 = never stop).
     * Returns { updated: [ids], remaining: [ids not reached] }.
     */
    const syncInvoices = (invoiceIds, options = {}) => {
        const minUsage = options.minUsage || 0;
        const ids = toIds(invoiceIds);
        const result = { updated: [], remaining: [] };
        if (!ids.length) return result;

        const sourcesByInvoice = getSourcesForInvoices(ids);
        const current = getCurrentValues(ids);
        const labelCache = {};

        for (let i = 0; i < ids.length; i++) {
            if (minUsage && remainingUsage() < minUsage) {
                result.remaining = ids.slice(i);
                break;
            }
            const invoiceId = ids[i];
            const label = buildLabel(sourcesByInvoice[invoiceId] || [], labelCache);
            if ((current[invoiceId] || '') === label) continue;

            try {
                record.submitFields({
                    type: record.Type.INVOICE,
                    id: invoiceId,
                    values: { [INVOICE_FIELD]: label },
                    options: { enableSourcing: false, ignoreMandatoryFields: true }
                });
                result.updated.push(invoiceId);
            } catch (e) {
                log.error({ title: `Could not update invoice ${invoiceId}`, details: e });
            }
        }
        return result;
    };

    /** Single-invoice convenience wrapper. Returns true when the value changed. */
    const syncInvoice = (invoiceId) => syncInvoices([invoiceId]).updated.length > 0;

    /** Invoices a Customer Deposit has been applied to (through its deposit applications). */
    const invoicesForDeposit = (depositId) => query.runSuiteQL({
        query: `SELECT DISTINCT inv.id
                  FROM nexttransactionlinelink d
                  JOIN transaction da ON da.id = d.nextdoc AND da.type = 'DepAppl'
                  JOIN nexttransactionlinelink a ON a.nextdoc = da.id
                  JOIN transaction inv ON inv.id = a.previousdoc AND inv.type = 'CustInvc'
                 WHERE d.previousdoc = ?`,
        params: [depositId]
    }).asMappedResults().map((r) => r.id);

    return { INVOICE_FIELD, syncInvoice, syncInvoices, invoicesForDeposit };
});