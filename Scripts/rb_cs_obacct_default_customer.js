/**
 * @NApiVersion 2.1
 * @NScriptType ClientScript
 * @NModuleScope SameAccount
 *
 * RB | CS | Other Billing Account – Defaults & Carrier Restriction
 *
 * Record: Other Billing Accounts (customrecord_packship_cust_3rdparty_acc)
 *
 * 1. Customer prefill (fallback): fills custrecordpackship_customer on new
 *    records when the UE script didn't (e.g. "+" on an unsaved Sales Order).
 * 2. Carrier restriction: only FedEx and UPS may be selected.
 *    - Removes other options (Stamps.com, USPS, etc.) from Pack Ship's
 *      carrier dropdown (custpage_packship_carrier_dp)
 *    - Rejects other carriers if selected
 *    - Blocks save if the selected carrier is not FedEx/UPS
 *
 * Owner: Nabeegh Ahmed
 */
define([], () => {

  const CUST_FIELD = 'custrecordpackship_customer';
  const CARRIER_FIELD = 'custrecordpackship_billtocarrier';   // stored value (text, set by Pack Ship)
  const CARRIER_SELECT_ID = 'custpage_packship_carrier_dp';   // Pack Ship's dropdown (what users see)
  const ALLOWED = ['FEDEX', 'UPS'];
  const ALLOWED_LABEL = 'FedEx or UPS';

  const norm = (v) => String(v || '').replace(/\s+/g, '').toUpperCase();
  const isAllowed = (v) => ALLOWED.includes(norm(v));

  /* ---------------- Customer prefill ---------------- */

  const getParam = (url, name) => {
    try { return new URL(url, window.location.origin).searchParams.get(name); }
    catch (e) { return null; }
  };

  const findCustomerId = () => {
    // 1) Popup opened from a Sales Order (+ icon) or Customer record
    try {
      const op = window.opener;
      if (op && typeof op.nlapiGetFieldValue === 'function') {
        const type = typeof op.nlapiGetRecordType === 'function' ? op.nlapiGetRecordType() : null;
        if (type === 'customer') {
          const id = op.nlapiGetRecordId();
          if (id) return id;
        }
        const entity = op.nlapiGetFieldValue('entity');
        if (entity) return entity;
      }
    } catch (e) { /* opener not reachable */ }

    // 2) Same tab, coming from the Customer record
    const ref = document.referrer || '';
    if (/\/entity\/(custjob|customer)\.nl/i.test(ref)) {
      const id = getParam(ref, 'id');
      if (id) return id;
    }

    // 3) Customer id passed in the URL
    const here = window.location.href;
    return getParam(here, 'record.' + CUST_FIELD) ||
           getParam(here, 'customer') ||
           getParam(here, 'custid') ||
           getParam(here, 'parent') ||
           null;
  };

  const prefillCustomer = (rec) => {
    if (rec.getValue({ fieldId: CUST_FIELD })) return; // UE already filled it
    const custId = findCustomerId();
    if (custId) {
      rec.setValue({ fieldId: CUST_FIELD, value: custId, ignoreFieldChange: true });
    }
  };

  /* ---------------- Carrier restriction ---------------- */

  const getCarrierSelect = (rec) => {
    try { return rec.getField({ fieldId: CARRIER_SELECT_ID }) || null; }
    catch (e) { return null; }
  };

  // Returns true once the dropdown is populated and trimmed
  const trimCarrierOptions = (rec) => {
    const fld = getCarrierSelect(rec);
    if (!fld) return false;

    let opts = [];
    try { opts = fld.getSelectOptions() || []; } catch (e) { return false; }
    if (!opts.length) return false; // not populated yet

    opts.forEach((o) => {
      if (o.value === '' || isAllowed(o.text)) return; // keep blank + FedEx/UPS
      try { fld.removeSelectOption({ value: o.value }); } catch (e) { /* ignore */ }
    });
    return true;
  };

  // Pack Ship may fill its dropdown after pageInit – retry for ~3 seconds
  const trimWithRetry = (rec, tries = 0) => {
    if (trimCarrierOptions(rec) || tries >= 15) return;
    setTimeout(() => trimWithRetry(rec, tries + 1), 200);
  };

  // Carrier the user picked: dropdown first, stored text field as fallback
  const getSelectedCarrier = (rec) => {
    if (getCarrierSelect(rec)) {
      let txt = '';
      try { txt = rec.getText({ fieldId: CARRIER_SELECT_ID }); } catch (e) { /* ignore */ }
      if (!txt) {
        try { txt = rec.getValue({ fieldId: CARRIER_SELECT_ID }); } catch (e) { /* ignore */ }
      }
      if (txt) return txt;
    }
    return rec.getValue({ fieldId: CARRIER_FIELD });
  };

  /* ---------------- Entry points ---------------- */

  const pageInit = (ctx) => {
    const rec = ctx.currentRecord;
    if (ctx.mode === 'create') prefillCustomer(rec);
    trimWithRetry(rec);
  };

  const validateField = (ctx) => {
    const { fieldId, currentRecord: rec } = ctx;
    if (fieldId !== CARRIER_SELECT_ID) return true;

    let val = '';
    try { val = rec.getText({ fieldId }) || rec.getValue({ fieldId }); } catch (e) { return true; }
    if (!val || isAllowed(val)) return true;

    alert('Only ' + ALLOWED_LABEL + ' accounts can be added here.');
    return false;
  };

  const saveRecord = (ctx) => {
    const carrier = getSelectedCarrier(ctx.currentRecord);
    if (isAllowed(carrier)) return true;

    alert('Shipping Carrier must be ' + ALLOWED_LABEL + '.');
    return false;
  };

  return { pageInit, validateField, saveRecord };
});