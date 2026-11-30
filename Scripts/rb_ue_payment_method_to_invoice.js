/**
 * @NApiVersion 2.1
 * @NScriptType UserEventScript
 * @NModuleScope SameAccount
 *
 * Royal Bag - Keep the invoice "Paid by" field (custbody_rb_pay_method) up to date.
 *
 * One script, deployed on four record types. Whatever fires it, it works out which
 * invoices are affected and rebuilds their label from everything applied to them:
 *
 *   Payment (Customer Payment)  -> invoices on its Apply tab
 *   Deposit Application         -> invoices on its Apply tab
 *   Customer Deposit            -> invoices the deposit has already been applied to
 *   Invoice                     -> itself (covers invoices created after the deposit/payment)
 *
 * Large payments: a User Event has 1,000 governance units. Updating an invoice costs ~10,
 * so a payment applied to ~85+ invoices can't finish in one run. The script updates as many
 * as it safely can and logs the rest. Saving the payment again finishes them: invoices that
 * are already correct are skipped at no cost, so each save picks up where the last one stopped.
 *
 * Deploy on each record type above | Events: blank (all) | Execute as: Administrator
 * Requires rb_pay_method_lib.js in the same folder.
 */
define(['N/record', 'N/log', './rb_pay_method_lib'], (record, log, lib) => {

    /** Stop when this many governance units remain, so the script always ends cleanly. */
    const USAGE_FLOOR = 50;

    /** Invoice IDs from a transaction's Apply sublist (applied lines only). */
    const appliedInvoiceIds = (rec) => {
        const ids = [];
        if (!rec) return ids;
        let lines = 0;
        try { lines = rec.getLineCount({ sublistId: 'apply' }); } catch (e) { return ids; }

        for (let i = 0; i < lines; i++) {
            const applied = rec.getSublistValue({ sublistId: 'apply', fieldId: 'apply', line: i });
            if (!applied) continue;
            const tranType = String(rec.getSublistValue({ sublistId: 'apply', fieldId: 'type', line: i }) || '');
            if (!/inv/i.test(tranType)) continue;
            const id = rec.getSublistValue({ sublistId: 'apply', fieldId: 'internalid', line: i })
                || rec.getSublistValue({ sublistId: 'apply', fieldId: 'doc', line: i });
            if (id) ids.push(String(id));
        }
        return ids;
    };

    const afterSubmit = (ctx) => {
        const { UserEventType } = ctx;
        const isDelete = ctx.type === UserEventType.DELETE;
        const recType = (ctx.newRecord || ctx.oldRecord).type;
        const recId = (ctx.newRecord || ctx.oldRecord).id;
        const sourceLabel = `${recType} ${recId}`;
        const invoiceIds = new Set();

        try {
            if (recType === record.Type.INVOICE) {
                // Our own field update fires as XEDIT - ignore it to avoid loops.
                if (isDelete || ctx.type === UserEventType.XEDIT) return;
                invoiceIds.add(String(recId));

            } else if (recType === record.Type.CUSTOMER_DEPOSIT) {
                if (isDelete) return; // its deposit applications are removed with it and fire on their own
                lib.invoicesForDeposit(recId).forEach((id) => invoiceIds.add(String(id)));

            } else {
                // Customer Payment / Deposit Application: before and after values,
                // so invoices that were unapplied get cleaned up too.
                appliedInvoiceIds(ctx.oldRecord).forEach((id) => invoiceIds.add(id));
                if (!isDelete) {
                    const fresh = record.load({ type: recType, id: recId });
                    appliedInvoiceIds(fresh).forEach((id) => invoiceIds.add(id));
                }
            }

            if (!invoiceIds.size) return;

            const result = lib.syncInvoices([...invoiceIds], { minUsage: USAGE_FLOOR });
            if (result.remaining.length) {
                log.audit({
                    title: `${result.remaining.length} invoices not updated yet - save ${sourceLabel} again to finish`,
                    details: `Updated ${result.updated.length}. Remaining invoice IDs: ${result.remaining.join(', ')}`
                });
            }

        } catch (e) {
            log.error({ title: `Pay method sync failed for ${sourceLabel}`, details: e });
        }
    };

    return { afterSubmit };
});