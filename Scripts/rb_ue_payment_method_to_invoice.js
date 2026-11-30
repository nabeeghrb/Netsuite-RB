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
 * so a payment applied to ~80+ invoices can't finish in one run. The script updates as many
 * as it safely can, then hands the rest to the pay method sync Map/Reduce in the background.
 *
 * Deploy on each record type above | Events: blank (all) | Execute as: Administrator
 * Requires rb_pay_method_lib.js in the same folder.
 */
define(['N/record', 'N/task', 'N/log', './rb_pay_method_lib'], (record, task, log, lib) => {

    /** Script ID of the pay method sync Map/Reduce (Script record > ID). Change if yours differs. */
    const SYNC_MR_SCRIPT_ID = 'customscript_rb_mr_inv_pay_method_sync';

    /** Stop and hand off when this many governance units remain (leaves room for the handoff). */
    const USAGE_FLOOR = 100;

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

    /** Sends invoices this run couldn't reach to the sync Map/Reduce. */
    const handOff = (invoiceIds, sourceLabel) => {
        try {
            const mrTask = task.create({
                taskType: task.TaskType.MAP_REDUCE,
                scriptId: SYNC_MR_SCRIPT_ID,
                params: { custscript_rb_pm_invoice_ids: invoiceIds.join(',') }
            });
            const taskId = mrTask.submit();
            log.audit({
                title: `Handed ${invoiceIds.length} invoices to background sync`,
                details: `${sourceLabel} | task ${taskId}`
            });
        } catch (e) {
            // Usually means every deployment of the sync script is busy. The scheduled
            // safety-net run will still fill any of these that are blank.
            log.error({
                title: `Could not hand off ${invoiceIds.length} invoices (${sourceLabel})`,
                details: { error: e, invoiceIds: invoiceIds.join(',') }
            });
        }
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
            if (result.remaining.length) handOff(result.remaining, sourceLabel);

        } catch (e) {
            log.error({ title: `Pay method sync failed for ${sourceLabel}`, details: e });
        }
    };

    return { afterSubmit };
});