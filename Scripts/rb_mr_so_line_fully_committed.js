/**
 * @NApiVersion 2.1
 * @NScriptType ScheduledScript
 *
 * Maintains custbody_rb_fully_committed on open Ship Complete sales orders.
 * Checked   = every open line's remaining quantity is fully committed.
 * Unchecked = at least one open line is short.
 *
 * Audit trail:
 *  - One AUDIT log per order whose flag changes (order #, internal id, old -> new, short lines).
 *  - One AUDIT summary per run (orders checked, flagged, unflagged, unchanged, failed).
 *  - ERROR log per order that fails to update.
 *  - Each flag change also appears in the order's System Notes (set by this script).
 */
define(['N/search', 'N/record', 'N/runtime', 'N/log'], (search, record, runtime, log) => {
  const FLAG = 'custbody_rb_fully_committed';
  const MIN_USAGE = 50;

  const SHORT_LINE_FORMULA =
    "CASE WHEN {quantity} - NVL({quantityshiprecv},0) > 0 " +
    "AND NVL({quantitycommitted},0) < {quantity} - NVL({quantityshiprecv},0) " +
    "THEN 1 ELSE 0 END";

  const execute = () => {
    const stats = { checked: 0, flagged: 0, unflagged: 0, unchanged: 0, failed: 0 };
    const flaggedOrders = [];
    const unflaggedOrders = [];
    let stoppedEarly = false;

    const paged = search.create({
      type: search.Type.SALES_ORDER,
      filters: [
        ['mainline', 'is', 'F'], 'AND',
        ['taxline', 'is', 'F'], 'AND',
        ['shipping', 'is', 'F'], 'AND',
        ['shipcomplete', 'is', 'T'], 'AND',
        // Excludes Pending Approval, Cancelled, Pending Billing, Billed, Closed
        ['status', 'noneof', ['SalesOrd:A', 'SalesOrd:C', 'SalesOrd:F', 'SalesOrd:G', 'SalesOrd:H']]
      ],
      columns: [
        search.createColumn({ name: 'internalid', summary: search.Summary.GROUP }),
        search.createColumn({ name: 'tranid', summary: search.Summary.GROUP }),
        search.createColumn({ name: FLAG, summary: search.Summary.GROUP }),
        search.createColumn({ name: 'formulanumeric', summary: search.Summary.SUM, formula: SHORT_LINE_FORMULA })
      ]
    }).runPaged({ pageSize: 1000 });

    outer:
    for (const range of paged.pageRanges) {
      const page = paged.fetch({ index: range.index });

      for (const r of page.data) {
        if (runtime.getCurrentScript().getRemainingUsage() < MIN_USAGE) {
          stoppedEarly = true;
          break outer;
        }

        stats.checked++;
        const id = r.getValue({ name: 'internalid', summary: search.Summary.GROUP });
        const tranId = r.getValue({ name: 'tranid', summary: search.Summary.GROUP });
        const current = r.getValue({ name: FLAG, summary: search.Summary.GROUP });
        const shortLines = Number(r.getValue({ name: 'formulanumeric', summary: search.Summary.SUM })) || 0;

        const shouldBe = shortLines === 0;
        const isNow = current === true || current === 'T';

        if (shouldBe === isNow) {
          stats.unchanged++;
          continue;
        }

        try {
          record.submitFields({
            type: record.Type.SALES_ORDER,
            id,
            values: { [FLAG]: shouldBe },
            options: { enableSourcing: false, ignoreMandatoryFields: true }
          });

          if (shouldBe) {
            stats.flagged++;
            flaggedOrders.push(tranId);
          } else {
            stats.unflagged++;
            unflaggedOrders.push(`${tranId} (${shortLines} short)`);
          }

          log.audit({
            title: `${tranId} ${shouldBe ? 'FLAGGED: all lines committed' : 'UNFLAGGED: lines short'}`,
            details: `SO ${tranId} (internal id ${id}) | ${isNow ? 'T' : 'F'} -> ${shouldBe ? 'T' : 'F'} | short lines: ${shortLines}`
          });
        } catch (e) {
          stats.failed++;
          log.error({
            title: `${tranId} update failed`,
            details: `SO ${tranId} (internal id ${id}) | wanted ${shouldBe ? 'T' : 'F'} | ${e.name}: ${e.message}`
          });
        }
      }
    }

    log.audit({
      title: stoppedEarly ? 'Run summary (stopped early, next run continues)' : 'Run summary',
      details:
        `Checked ${stats.checked} | Flagged ${stats.flagged} | Unflagged ${stats.unflagged} | ` +
        `Unchanged ${stats.unchanged} | Failed ${stats.failed}` +
        (flaggedOrders.length ? ` || Flagged: ${truncate(flaggedOrders)}` : '') +
        (unflaggedOrders.length ? ` || Unflagged: ${truncate(unflaggedOrders)}` : '')
    });
  };

  // Log details are capped at 3,999 characters.
  const truncate = (list) => {
    const text = list.join(', ');
    return text.length > 1500 ? `${text.slice(0, 1500)}... (+ more, see per-order logs)` : text;
  };

  return { execute };
});