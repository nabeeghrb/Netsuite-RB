/**
 * @NApiVersion 2.1
 * @NScriptType Suitelet
 * @NModuleScope SameAccount
 *
 * RoyalBag weekly L10 scorecard — pod member page, live from NetSuite.
 * SINGLE-FILE BUILD: upload this one file, create a Suitelet script from it, deploy.
 *
 * Opens as the person viewing it (runtime.getCurrentUser()); a rep only ever sees their
 * own scorecard. Every load pulls the records with SuiteQL and computes on the spot —
 * no scheduled task, no weekly rebuild; the four-week window rolls forward every Monday.
 *
 * DEPLOYMENT (see the notes at the bottom of this header):
 *   - Status: Released. Audience: sales + support roles, plus your admin role.
 *   - Execute As Role: a role that can read ALL messages, support cases, phone calls,
 *     customers and transactions (e.g. Administrator). Without it a rep restricted to
 *     their own records silently gets different numbers.
 *
 * Who sees what: a rep sees ONLY their own scorecard. Users logged in with one of the
 * MANAGER_ROLES below also get a rep dropdown and can open any rep's scorecard. For
 * everyone else the dropdown is not rendered and &rep= is ignored.
 *
 * Time zones: NetSuite hands back message times in UTC, phone calls in Eastern, and
 * support cases / customers / transactions in the LOGGED-IN USER'S time zone. Each is
 * converted to the office clock (Eastern) for the business-hours measures, and every
 * time shown on the page is converted to the viewer's own time zone.
 *
 * Optional script parameters (safe to leave unset):
 *   custscript_rb_sc_cache_minutes   Integer: how long a computed page is reused (default 30, 0 = off).
 *                                    One computation builds EVERY rep's page, so after the first
 *                                    load all reps (and the manager dropdown) are instant.
 *
 * URL options: &refresh=1 (skip the cache)
 *
 * Sections: 1 config · 2 company calendar · 3 engine (port of engine.py / scorecard.py /
 * personal.py, parity-tested value-for-value) · 4 page (generated from personal.py) ·
 * 5 Suitelet (SuiteQL, lookups, access, cache).
 */
define(['N/query', 'N/runtime', 'N/file', 'N/cache', 'N/url', 'N/log'],
function (query, runtime, file, cache, url, log) {

    // ===================================================================== 1. CONFIG
    // Roles that get the rep dropdown (internal ids from Setup > Users/Roles > Manage Roles):
    // 3 Administrator · 1174 GPI - CEO · 1028 GPI - COO · 1029 GPI - Sales Manager
    var MANAGER_ROLES = [3, 1174, 1028, 1029];

    // ---- Retention (rows #17i/#17j/#17k), computed live on the retention system's own
    // rules — a port of process_pod.py, parity-tested customer by customer.
    // Retention is computed per POD, as the retention dashboards are: who owns a merged
    // account name and which accounts count as "strategic" both depend on the whole pod.
    // Keep in step with the POD REGISTRY in the retention-pod skill.
    var RET_PODS = [
        { name: 'Fay pod',   ids: [749, 496615, 1006783] },     // Fay, Taylor, Gianna
        { name: 'Mendy pod', ids: [8, 21, 317501] },            // Mendy, Renee, Sruly
        { name: 'Riki',      ids: [20] }                        // Riki standalone
    ];
    // Account exceptions — snooze / note / transferred. Copied from the retention-pod
    // skill's GLOBAL ACCOUNT EXCEPTIONS (Sara, 2026-10-05). This list is DATA: when Sara
    // changes it there, change it here. A snooze without BOTH a reactivate date and a
    // reason is not a snooze — it is treated as a note, exactly as the retention system does.
    var RET_EXCEPTIONS = [
        {
                "name": "Mario Badescu",
                "owner": "Mendy Eagle",
                "type": "snooze",
                "until": "2026-12-31",
                "reason": "Large order last year; expected to reorder around year-end."
        },
        {
                "name": "SMM Holdings LLC",
                "owner": "Mendy Eagle",
                "type": "snooze",
                "until": null,
                "reason": "$77K blanket PO draws down over time (false decline)."
        },
        {
                "name": "Oh Nuts",
                "owner": "Mendy Eagle",
                "type": "snooze",
                "until": null,
                "reason": "$20K blanket PO, same false-decline mechanism."
        },
        {
                "name": "AMR Management",
                "owner": "Mendy Eagle",
                "type": "snooze",
                "until": null,
                "reason": "Company closed down."
        },
        {
                "name": "FAROUK Systems",
                "owner": "Mendy Eagle",
                "type": "snooze",
                "until": "2026-08-31",
                "reason": "Blanket PO; new one to be arranged, then it resurfaces."
        },
        {
                "name": "Spice Kingdom",
                "owner": "Mendy Eagle",
                "type": "snooze",
                "until": "2026-09-30",
                "reason": "Still has stock from last order."
        },
        {
                "name": "Richard Bauer & Co.",
                "owner": "Mendy Eagle",
                "type": "note",
                "until": null,
                "reason": "Genuinely declining for a real reason — reseller's end customer reduced usage. New lower baseline."
        },
        {
                "name": "Robin Industries",
                "owner": "Renee Goldenberg",
                "type": "snooze",
                "until": "2026-10-15",
                "reason": "Overstocked; resurfaces mid-October."
        },
        {
                "name": "Bag Factory",
                "owner": "Renee Goldenberg",
                "type": "snooze",
                "until": null,
                "reason": "OK to be lost — cheaper backup supplier."
        },
        {
                "name": "Crown Staple",
                "owner": "Renee Goldenberg",
                "type": "snooze",
                "until": null,
                "reason": "OK to be lost — lost on price."
        },
        {
                "name": "Wilmington Fibre",
                "owner": "Renee Goldenberg",
                "type": "snooze",
                "until": null,
                "reason": "Deprioritized — ceiling ~$300-600."
        },
        {
                "name": "Ken Craft",
                "owner": "Renee Goldenberg",
                "type": "snooze",
                "until": null,
                "reason": "Long-dormant; Renee's call."
        },
        {
                "name": "Tara & Sons",
                "owner": "Renee Goldenberg",
                "type": "snooze",
                "until": null,
                "reason": "Low-priority pile."
        },
        {
                "name": "Matachi",
                "owner": "Renee Goldenberg",
                "type": "snooze",
                "until": null,
                "reason": "Explicitly told not to reach out."
        },
        {
                "name": "Smith & Warren",
                "owner": "Renee Goldenberg",
                "type": "note",
                "until": null,
                "reason": "Real cadence ~5-7 months, not 3. Don't chase as overdue."
        },
        {
                "name": "Precision Resource",
                "owner": "Renee Goldenberg",
                "type": "note",
                "until": null,
                "reason": "Real cadence ~6 months, not 4."
        },
        {
                "name": "Lions Services",
                "owner": "Fay Singer",
                "type": "note",
                "until": null,
                "reason": "Orders every ~2.5 months; the extra spot order was a one-off."
        },
        {
                "name": "Tedder Industries",
                "owner": "Fay Singer",
                "type": "snooze",
                "until": "2026-10-01",
                "reason": "Ordered extra to last longer; expected Fall 2026."
        },
        {
                "name": "The Smart Group",
                "owner": "Fay Singer",
                "type": "snooze",
                "until": null,
                "reason": "Now orders through Bizink."
        },
        {
                "name": "Schoolhouse Supplies",
                "owner": "Fay Singer",
                "type": "snooze",
                "until": "2027-06-01",
                "reason": "Stocked until summer 2027."
        },
        {
                "name": "Selkirk Sport",
                "owner": "Fay Singer",
                "type": "snooze",
                "until": "2026-10-01",
                "reason": "Will reorder Fall 2026."
        },
        {
                "name": "Tri Pro Graphics & Packaging",
                "owner": "Fay Singer",
                "type": "transferred",
                "until": null,
                "reason": "End customer moved the business; regained via another reseller."
        }
    ];

    // ===================================================================== 2. CALENDAR
    // Carried over as data from the ticket dashboard's calendar.json (calendar_rules.py).
    // Do NOT hand-edit and do NOT derive a second calendar.
    var CAL, E, PAGE, RET, INIT_ERR = null;
    /** All setup runs on first request, inside error handling, so nothing can fail while NetSuite loads the file. */
    function init(at) {
    if (E) return;
    at('init: calendar');
    CAL = (function () {
    return {
"timezone": "America/New_York",
"week": {
"0": [
9.0,
17.0
],
"1": [
9.0,
17.0
],
"2": [
9.0,
17.0
],
"3": [
9.0,
17.0
],
"4": [
9.0,
13.0
]
},
"eve_close": 13.0,
"first": "2025-01-01",
"last": "2027-12-24",
"days": {
"2025-01-01": {
"kind": "closed",
"closes_at": null,
"names": [
"New Year's Day"
]
},
"2025-03-14": {
"kind": "closed",
"closes_at": null,
"names": [
"Purim"
]
},
"2025-04-12": {
"kind": "weekend",
"closes_at": 13.0,
"names": [
"Pesach eve"
]
},
"2025-04-13": {
"kind": "weekend",
"closes_at": null,
"names": [
"Pesach"
]
},
"2025-04-14": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2025-04-15": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2025-04-16": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2025-04-17": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2025-04-18": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2025-04-19": {
"kind": "weekend",
"closes_at": null,
"names": [
"Pesach"
]
},
"2025-04-20": {
"kind": "weekend",
"closes_at": null,
"names": [
"Pesach"
]
},
"2025-05-26": {
"kind": "closed",
"closes_at": null,
"names": [
"Memorial Day"
]
},
"2025-06-01": {
"kind": "weekend",
"closes_at": 13.0,
"names": [
"Shavuos eve"
]
},
"2025-06-02": {
"kind": "closed",
"closes_at": null,
"names": [
"Shavuos"
]
},
"2025-06-03": {
"kind": "closed",
"closes_at": null,
"names": [
"Shavuos"
]
},
"2025-07-04": {
"kind": "closed",
"closes_at": null,
"names": [
"Independence Day"
]
},
"2025-08-03": {
"kind": "weekend",
"closes_at": null,
"names": [
"9 of Av"
]
},
"2025-09-01": {
"kind": "closed",
"closes_at": null,
"names": [
"Labor Day"
]
},
"2025-09-22": {
"kind": "half",
"closes_at": 13.0,
"names": [
"Rosh Hashana eve"
]
},
"2025-09-23": {
"kind": "closed",
"closes_at": null,
"names": [
"Rosh Hashana"
]
},
"2025-09-24": {
"kind": "closed",
"closes_at": null,
"names": [
"Rosh Hashana"
]
},
"2025-10-01": {
"kind": "half",
"closes_at": 13.0,
"names": [
"Yom Kippur eve"
]
},
"2025-10-02": {
"kind": "closed",
"closes_at": null,
"names": [
"Yom Kippur"
]
},
"2025-10-06": {
"kind": "half",
"closes_at": 13.0,
"names": [
"Succos eve"
]
},
"2025-10-07": {
"kind": "closed",
"closes_at": null,
"names": [
"Succos"
]
},
"2025-10-08": {
"kind": "closed",
"closes_at": null,
"names": [
"Succos"
]
},
"2025-10-09": {
"kind": "closed",
"closes_at": null,
"names": [
"Succos"
]
},
"2025-10-10": {
"kind": "closed",
"closes_at": null,
"names": [
"Succos"
]
},
"2025-10-11": {
"kind": "weekend",
"closes_at": null,
"names": [
"Succos"
]
},
"2025-10-12": {
"kind": "weekend",
"closes_at": null,
"names": [
"Succos"
]
},
"2025-10-13": {
"kind": "closed",
"closes_at": null,
"names": [
"Succos"
]
},
"2025-10-14": {
"kind": "closed",
"closes_at": null,
"names": [
"Shmini Atzeres"
]
},
"2025-10-15": {
"kind": "closed",
"closes_at": null,
"names": [
"Simchas Torah"
]
},
"2025-11-27": {
"kind": "closed",
"closes_at": null,
"names": [
"Thanksgiving"
]
},
"2025-12-25": {
"kind": "closed",
"closes_at": null,
"names": [
"Christmas"
]
},
"2026-01-01": {
"kind": "closed",
"closes_at": null,
"names": [
"New Year's Day"
]
},
"2026-03-03": {
"kind": "closed",
"closes_at": null,
"names": [
"Purim"
]
},
"2026-04-01": {
"kind": "half",
"closes_at": 13.0,
"names": [
"Pesach eve"
]
},
"2026-04-02": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2026-04-03": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2026-04-04": {
"kind": "weekend",
"closes_at": null,
"names": [
"Pesach"
]
},
"2026-04-05": {
"kind": "weekend",
"closes_at": null,
"names": [
"Pesach"
]
},
"2026-04-06": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2026-04-07": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2026-04-08": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2026-04-09": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2026-05-21": {
"kind": "half",
"closes_at": 13.0,
"names": [
"Shavuos eve"
]
},
"2026-05-22": {
"kind": "closed",
"closes_at": null,
"names": [
"Shavuos"
]
},
"2026-05-23": {
"kind": "weekend",
"closes_at": null,
"names": [
"Shavuos"
]
},
"2026-05-25": {
"kind": "closed",
"closes_at": null,
"names": [
"Memorial Day"
]
},
"2026-07-03": {
"kind": "closed",
"closes_at": null,
"names": [
"Independence Day"
]
},
"2026-07-23": {
"kind": "closed",
"closes_at": null,
"names": [
"9 of Av"
]
},
"2026-09-07": {
"kind": "closed",
"closes_at": null,
"names": [
"Labor Day"
]
},
"2026-09-11": {
"kind": "half",
"closes_at": 13.0,
"names": [
"Rosh Hashana eve"
]
},
"2026-09-12": {
"kind": "weekend",
"closes_at": null,
"names": [
"Rosh Hashana"
]
},
"2026-09-13": {
"kind": "weekend",
"closes_at": null,
"names": [
"Rosh Hashana"
]
},
"2026-09-20": {
"kind": "weekend",
"closes_at": 13.0,
"names": [
"Yom Kippur eve"
]
},
"2026-09-21": {
"kind": "closed",
"closes_at": null,
"names": [
"Yom Kippur"
]
},
"2026-09-25": {
"kind": "half",
"closes_at": 13.0,
"names": [
"Succos eve"
]
},
"2026-09-26": {
"kind": "weekend",
"closes_at": null,
"names": [
"Succos"
]
},
"2026-09-27": {
"kind": "weekend",
"closes_at": null,
"names": [
"Succos"
]
},
"2026-09-28": {
"kind": "closed",
"closes_at": null,
"names": [
"Succos"
]
},
"2026-09-29": {
"kind": "closed",
"closes_at": null,
"names": [
"Succos"
]
},
"2026-09-30": {
"kind": "closed",
"closes_at": null,
"names": [
"Succos"
]
},
"2026-10-01": {
"kind": "closed",
"closes_at": null,
"names": [
"Succos"
]
},
"2026-10-02": {
"kind": "closed",
"closes_at": null,
"names": [
"Succos"
]
},
"2026-10-03": {
"kind": "weekend",
"closes_at": null,
"names": [
"Shmini Atzeres"
]
},
"2026-10-04": {
"kind": "weekend",
"closes_at": null,
"names": [
"Simchas Torah"
]
},
"2026-11-26": {
"kind": "closed",
"closes_at": null,
"names": [
"Thanksgiving"
]
},
"2026-12-25": {
"kind": "closed",
"closes_at": null,
"names": [
"Christmas"
]
},
"2027-01-01": {
"kind": "closed",
"closes_at": null,
"names": [
"New Year's Day"
]
},
"2027-03-23": {
"kind": "closed",
"closes_at": null,
"names": [
"Purim"
]
},
"2027-04-21": {
"kind": "half",
"closes_at": 13.0,
"names": [
"Pesach eve"
]
},
"2027-04-22": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2027-04-23": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2027-04-24": {
"kind": "weekend",
"closes_at": null,
"names": [
"Pesach"
]
},
"2027-04-25": {
"kind": "weekend",
"closes_at": null,
"names": [
"Pesach"
]
},
"2027-04-26": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2027-04-27": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2027-04-28": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2027-04-29": {
"kind": "closed",
"closes_at": null,
"names": [
"Pesach"
]
},
"2027-05-31": {
"kind": "closed",
"closes_at": null,
"names": [
"Memorial Day"
]
},
"2027-06-10": {
"kind": "half",
"closes_at": 13.0,
"names": [
"Shavuos eve"
]
},
"2027-06-11": {
"kind": "closed",
"closes_at": null,
"names": [
"Shavuos"
]
},
"2027-06-12": {
"kind": "weekend",
"closes_at": null,
"names": [
"Shavuos"
]
},
"2027-07-05": {
"kind": "closed",
"closes_at": null,
"names": [
"Independence Day"
]
},
"2027-08-12": {
"kind": "closed",
"closes_at": null,
"names": [
"9 of Av"
]
},
"2027-09-06": {
"kind": "closed",
"closes_at": null,
"names": [
"Labor Day"
]
},
"2027-10-01": {
"kind": "half",
"closes_at": 13.0,
"names": [
"Rosh Hashana eve"
]
},
"2027-10-02": {
"kind": "weekend",
"closes_at": null,
"names": [
"Rosh Hashana"
]
},
"2027-10-03": {
"kind": "weekend",
"closes_at": null,
"names": [
"Rosh Hashana"
]
},
"2027-10-10": {
"kind": "weekend",
"closes_at": 13.0,
"names": [
"Yom Kippur eve"
]
},
"2027-10-11": {
"kind": "closed",
"closes_at": null,
"names": [
"Yom Kippur"
]
},
"2027-10-15": {
"kind": "half",
"closes_at": 13.0,
"names": [
"Succos eve"
]
},
"2027-10-16": {
"kind": "weekend",
"closes_at": null,
"names": [
"Succos"
]
},
"2027-10-17": {
"kind": "weekend",
"closes_at": null,
"names": [
"Succos"
]
},
"2027-10-18": {
"kind": "closed",
"closes_at": null,
"names": [
"Succos"
]
},
"2027-10-19": {
"kind": "closed",
"closes_at": null,
"names": [
"Succos"
]
},
"2027-10-20": {
"kind": "closed",
"closes_at": null,
"names": [
"Succos"
]
},
"2027-10-21": {
"kind": "closed",
"closes_at": null,
"names": [
"Succos"
]
},
"2027-10-22": {
"kind": "closed",
"closes_at": null,
"names": [
"Succos"
]
},
"2027-10-23": {
"kind": "weekend",
"closes_at": null,
"names": [
"Shmini Atzeres"
]
},
"2027-10-24": {
"kind": "weekend",
"closes_at": null,
"names": [
"Simchas Torah"
]
},
"2027-11-25": {
"kind": "closed",
"closes_at": null,
"names": [
"Thanksgiving"
]
},
"2027-12-24": {
"kind": "closed",
"closes_at": null,
"names": [
"Christmas"
]
}
}
};
})();

    // ===================================================================== 3. ENGINE
    at('init: engine');
    E = (function (CAL) {

    // ------------------------------------------------------------ rosters
    // Every identity record per rep. Resolved against message.entity/author, not
    // employee — several reps send mail under a Contact or CustJob record.
    var IDS = {
        Fay: [749, 74925, 709177],
        Mendy: [8, 49875, 54892],
        Taylor: [496615, 938190],
        Gianna: [1006783],
        Sruly: [317501],
        Renee: [21, 54934, 55060, 43439],
        Riki: [20],
        Moshe: [653584, 723235, 666412]
    };
    var REP = {};
    Object.keys(IDS).forEach(function (r) { IDS[r].forEach(function (i) { REP[i] = r; }); });

    // Primary employee record per person. scorecard.py uses this narrower map
    // (not REP) for the call-AI and open-ticket rows; kept separate on purpose so
    // the numbers reproduce exactly.
    var RID = { 749: 'Fay', 8: 'Mendy', 20: 'Riki', 21: 'Renee', 496615: 'Taylor',
        317501: 'Sruly', 1006783: 'Gianna', 653584: 'Moshe', 729961: 'Ari' };
    var OWN = { 749: 'Fay', 8: 'Mendy', 20: 'Riki', 21: 'Renee', 496615: 'Taylor',
        317501: 'Sruly', 1006783: 'Gianna', 653584: 'Moshe' };
    // employee id of the person viewing the Suitelet -> whose scorecard it is
    var EMPLOYEE_TO_REP = { 749: 'Fay', 8: 'Mendy', 496615: 'Taylor', 1006783: 'Gianna',
        317501: 'Sruly', 21: 'Renee', 20: 'Riki', 653584: 'Moshe' };

    var FULL = { Fay: 'Fay Singer', Mendy: 'Mendy Eagle', Taylor: 'Taylor Kennedy',
        Gianna: 'Gianna Saviano', Sruly: 'Sruly Marsow', Renee: 'Renee Goldenberg',
        Riki: 'Riki Friedman', Moshe: 'Moshe Naiman', Sara: 'Sara Ziegler' };
    var PODS = {
        Evergreen: { lead: 'Fay', members: ['Fay', 'Taylor', 'Gianna'] },
        Mendy: { lead: 'Mendy', members: ['Mendy', 'Renee', 'Sruly'] }
    };
    var POD_OF = {};
    Object.keys(PODS).forEach(function (p) { PODS[p].members.forEach(function (m) { POD_OF[m] = p; }); });
    var REPS = ['Fay', 'Taylor', 'Gianna', 'Mendy', 'Renee', 'Sruly'];
    var OTHER = ['Moshe', 'Riki'];          // measured, not pod-scored
    var EVERYONE = ['Fay', 'Mendy', 'Taylor', 'Gianna', 'Sruly', 'Renee', 'Riki', 'Moshe'];

    var AUTOMATION = { 351732: 1, 112863: 1, '-4': 1, '-5': 1 };   // RB Customer Support, Billing, system
    // Colleagues who legitimately answer customers but are not on the scorecard.
    // Their replies count towards COVERAGE, never towards a rep's SPEED.
    var COLLEAGUE = {
        903165: 'Veronica Marpuri (procurement)',
        134082: 'Rachel Gestetner (procurement)',
        6: 'Gitty Fasten (procurement)',
        829265: 'Samuel Rephen (bookkeeping)',
        448221: 'Jessica Magill'
    };
    var CATCHALL = { 28480: 1, 50200: 1, 74925: 1 };
    // How the catch-all buckets are labelled everywhere a customer name appears.
    var NAME_OVERRIDE = { 28480: 'C999 Anonymous (catch-all)', 50200: 'Royal Bag Inc (own record)' };

    // Sara, 5 Oct: no individual Sales $ row, and no commitments row, for these three.
    var NO_SALES = { Taylor: 1, Gianna: 1, Sruly: 1 };
    var NO_COMMITMENTS = { Taylor: 1, Gianna: 1, Sruly: 1 };
    var TICKET_ROW = ['Taylor', 'Gianna', 'Sruly'];
    var TICKET_HOLDERS = ['Moshe', 'Sruly', 'Taylor', 'Gianna'];
    var NO_RETENTION = { Moshe: 1 };
    var TARGETS = { Fay: 64583, Mendy: 58333, Riki: 16607, Renee: 29000 };
    var STALE = 10;           // business days untouched before a ticket counts as stalled
    // Row notes that describe the population rather than the number. Edit here.
    var NOTE = { Renee: 'on paid family leave for this window — rows are blank, not zero' };
    var ACT = { 1: 'Sales follow-up', 2: 'Credit needed', 3: 'Replacement needed', 4: 'Operations review' };
    var STN = { 1: 'New', 3: 'Escalated', 4: 'Re-Opened', 6: 'Awaiting customer',
        7: 'Customer responded', 9: 'Reviewing' };

    // ------------------------------------------------------------ time
    // Every naive datetime is held as milliseconds from Date.UTC(...) of its wall
    // clock fields. Nothing here ever consults the server's time zone.
    var MIN = 60000, HOUR = 3600000, DAY = 86400000;
    var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    function P(s) {                         // 'YYYY-MM-DD HH:MM:SS' -> ms
        if (!s) return null;
        var m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(s));
        if (!m) return null;
        return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
    }
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    function iso(ms) {
        var d = new Date(ms);
        return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
    }
    function fmtMin(ms) {
        var d = new Date(ms);
        return iso(ms) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
    }
    function floorDay(ms) { return Math.floor(ms / DAY) * DAY; }
    function weekday(ms) { return (new Date(ms).getUTCDay() + 6) % 7; }   // Mon=0, like Python

    // US Eastern daylight time: 2nd Sunday of March 07:00 UTC -> 1st Sunday of Nov 06:00 UTC.
    function nthSunday(y, month0, n) {
        var first = new Date(Date.UTC(y, month0, 1)).getUTCDay();
        return Date.UTC(y, month0, 1 + ((7 - first) % 7) + 7 * (n - 1));
    }
    function isEDT(utcMs) {
        var y = new Date(utcMs).getUTCFullYear();
        return utcMs >= nthSunday(y, 2, 2) + 7 * HOUR && utcMs < nthSunday(y, 10, 1) + 6 * HOUR;
    }
    function utcToEtDst(ms) { return ms - (isEDT(ms) ? 4 : 5) * HOUR; }
    function utcToEtFixed(ms) { return ms - 4 * HOUR; }      // the Python's rule; parity tests only

    // ---- any viewer's time zone, without relying on Intl --------------------------
    // [standard offset in hours, follows US daylight-saving rules]
    var ZONES = {
        'America/New_York': [-5, 1, 'ET'], 'America/Detroit': [-5, 1, 'ET'], 'US/Eastern': [-5, 1, 'ET'],
        'America/Indiana/Indianapolis': [-5, 1, 'ET'], 'America/Kentucky/Louisville': [-5, 1, 'ET'],
        'America/Chicago': [-6, 1, 'CT'], 'US/Central': [-6, 1, 'CT'],
        'America/Denver': [-7, 1, 'MT'], 'US/Mountain': [-7, 1, 'MT'], 'America/Phoenix': [-7, 0, 'MST'],
        'America/Los_Angeles': [-8, 1, 'PT'], 'US/Pacific': [-8, 1, 'PT'],
        'America/Anchorage': [-9, 1, 'AKT'], 'Pacific/Honolulu': [-10, 0, 'HST'],
        'America/Puerto_Rico': [-4, 0, 'AST'], 'UTC': [0, 0, 'UTC'], 'GMT': [0, 0, 'GMT'], 'Etc/UTC': [0, 0, 'UTC'],
        'Asia/Karachi': [5, 0, 'PKT'], 'Asia/Kolkata': [5.5, 0, 'IST'], 'Asia/Calcutta': [5.5, 0, 'IST'],
        'Asia/Manila': [8, 0, 'PHT']
    };
    /**
     * A converter between UTC and one zone's wall clock. Zones not in the table use the
     * fixed offset NetSuite reports for the session right now (fallbackMin), and say so.
     */
    function zone(tz, fallbackMin) {
        var z = ZONES[tz];
        if (!z) {
            var off = (fallbackMin || 0) * MIN;
            return { known: false, label: tz || 'UTC', fromUtc: function (u) { return u + off; },
                toUtc: function (n) { return n - off; } };
        }
        var std = z[0] * HOUR, dst = !!z[1];
        function inDst(u) {
            if (!dst) return false;
            var y = new Date(u).getUTCFullYear();
            return u >= nthSunday(y, 2, 2) + 2 * HOUR - std && u < nthSunday(y, 10, 1) + 2 * HOUR - (std + HOUR);
        }
        return {
            known: true, label: z[2],
            fromUtc: function (u) { return u + std + (inDst(u) ? HOUR : 0); },
            toUtc: function (n) { var u = n - std - HOUR; return inDst(u) ? u : n - std; }
        };
    }
    function fmtSec(ms) { return fmtMin(ms) + ':' + pad(new Date(ms).getUTCSeconds()); }

    // Python's round(): half-to-even on the exact binary value.
    function pyRound(x, nd) {
        if (x == null || !isFinite(x)) return x;
        nd = nd || 0;
        var neg = x < 0, s, dot;
        try { s = Math.abs(x).toFixed(30); } catch (e) { s = Math.abs(x).toFixed(20); }
        dot = s.indexOf('.');
        var ip = s.slice(0, dot), fp = s.slice(dot + 1);
        var keep = ip + fp.slice(0, nd), rest = fp.slice(nd);
        var up;
        if (rest[0] > '5') up = true;
        else if (rest[0] < '5') up = false;
        else if (/[1-9]/.test(rest.slice(1))) up = true;
        else up = (+keep[keep.length - 1]) % 2 === 1;
        var digits = keep.split('').map(Number);
        if (up) {
            var i = digits.length - 1;
            while (i >= 0) { if (digits[i] === 9) { digits[i] = 0; i--; } else { digits[i]++; break; } }
            if (i < 0) digits.unshift(1);
        }
        var str = digits.join('');
        var v = nd ? +(str.slice(0, str.length - nd) + '.' + str.slice(str.length - nd)) : +str;
        return neg ? -v : v;
    }

    // ------------------------------------------------------- business clock
    // Mon-Thu 09:00-17:00, Fri 09:00-13:00 ET, minus every closure in the company
    // calendar (Jewish holidays and their eves, six US holidays).
    var HOURS = { 0: [9, 17], 1: [9, 17], 2: [9, 17], 3: [9, 17], 4: [9, 13] };
    var CLOSURES = {}, HALFDAYS = {};
    Object.keys(CAL.days).forEach(function (k) {
        var v = CAL.days[k];
        if (v.kind === 'closed') CLOSURES[k] = 1;
        if (v.kind === 'half' && v.closes_at) HALFDAYS[k] = v.closes_at;
    });

    var WIN_CACHE = {};
    function win(dayMs) {
        if (dayMs in WIN_CACHE) return WIN_CACHE[dayMs];
        return (WIN_CACHE[dayMs] = win0(dayMs));
    }
    function win0(dayMs) {
        var k = iso(dayMs), wd = weekday(dayMs);
        if (CLOSURES[k] || !HOURS[wd]) return null;
        var a = HOURS[wd][0], b = HOURS[wd][1];
        if (HALFDAYS[k] != null) b = Math.min(b, HALFDAYS[k]);
        if (b <= a) return null;
        return [dayMs + Math.trunc(a) * HOUR, dayMs + Math.trunc(b) * HOUR];
    }

    /** Business minutes between two ET datetimes. */
    function bmin(t0, t1) {
        if (t1 <= t0) return 0;
        var tot = 0, d = floorDay(t0), end = floorDay(t1);
        while (d <= end) {
            var w = win(d);
            if (w) {
                var s = Math.max(w[0], t0), e = Math.min(w[1], t1);
                if (e > s) tot += ((e - s) / 1000) / 60;
            }
            d += DAY;
        }
        return tot;
    }

    /** An event outside business hours starts the clock at the next open. */
    function clockStart(t) {
        var d = floorDay(t);
        for (var i = 0; i < 14; i++) {
            var w = win(d);
            if (w) {
                if (t <= w[0]) return w[0];
                if (t < w[1]) return t;
            }
            d += DAY;
        }
        return t;
    }

    // ------------------------------------------------------- the window
    /** Four complete Mon-Sun weeks ending the Sunday before today, oldest first. */
    function weeksEnding(todayIso) {
        var t = P(todayIso), monday = t - weekday(t) * DAY, out = [];
        for (var i = 0; i < 4; i++) {
            var a = monday - 7 * (4 - i) * DAY;
            out.push([iso(a), iso(a + 6 * DAY)]);
        }
        return out;
    }
    function weekLabel(w) {
        var a = new Date(P(w[0])), b = new Date(P(w[1]));
        if (a.getUTCMonth() === b.getUTCMonth())
            return a.getUTCDate() + '–' + b.getUTCDate() + ' ' + MON[b.getUTCMonth()];
        return a.getUTCDate() + ' ' + MON[a.getUTCMonth()] + '–' + b.getUTCDate() + ' ' + MON[b.getUTCMonth()];
    }
    /** A week with no business minutes at all is a closure week: blank, never zero. */
    function closedWeeks(weeks) {
        var idx = [], why = {};
        weeks.forEach(function (w, i) {
            var a = P(w[0]);
            if (bmin(a, a + 7 * DAY) === 0) {
                idx.push(i);
                var names = [];
                for (var d = a; d < a + 7 * DAY; d += DAY) {
                    var c = CAL.days[iso(d)];
                    if (c && c.kind === 'closed') (c.names || []).forEach(function (n) {
                        if (names.indexOf(n) < 0) names.push(n);
                    });
                }
                why[i] = names.join(', ');
            }
        });
        return { idx: idx, why: why };
    }
    function dayMonth(isoStr) {
        var d = new Date(P(isoStr));
        return d.getUTCDate() + ' ' + MON[d.getUTCMonth()];
    }

    // --------------------------------------------- stage-1 exclusion rules
    var MACHINE = [
        [/^authorization expiration/, 'Payment gateway notice'],
        [/^ups:.*one-time passcode/, 'UPS passcode'],
        [/ups needs info for customs/, 'UPS customs bot'],
        [/^a paypal request has been approved/, 'PayPal bot'],
        [/^bill payments have been scheduled/, 'AP bot'],
        [/has sent you a package/, 'File-transfer notice'],
        [/^new message in general mb/, 'Voicemail notice'],
        [/^new fax message/, 'Fax notice'],
        [/(missed call & voicemail|voice message from|ringcentral)/, 'Voicemail notice'],
        [/^(customer support|order inquiry|sample request)\s*-\s*\d+$/, 'Web-form auto-ticket'],
        [/^(automatic reply|out of office|automatische|automatic response)/, 'Out-of-office auto-reply'],
        [/(undeliverable|delivery has failed|mail delivery failed)/, 'Bounce']
    ];
    var NOREPLY_LIST = /(new supply manager order request|new service request.*location id|total w)/;

    /** Returns [inDenominator, reason]. */
    function classify(subj) {
        var s = String(subj || '').toLowerCase().trim();
        for (var i = 0; i < MACHINE.length; i++) if (MACHINE[i][0].test(s)) return [false, MACHINE[i][1]];
        if (NOREPLY_LIST.test(s)) return [false, 'Total Wine no-reply list'];
        if (!s) return [false, 'Empty subject'];
        return [true, 'Customer email'];
    }
    function isOOO(subj) { return classify(subj)[1] === 'Out-of-office auto-reply'; }

    // Reply prefixes in every language seen in this mailbox, plus Exchange's tags.
    var PREFIX = /^\s*(re|fw|fwd|aw|tr|res|rif|sv|vs|vb|antw|回复|答复|轉寄|转发|回覆)\s*[:：]\s*/i;
    var TAG = /^\s*[\[\{\(]\s*(external|extern|ext|caution|suspected spam)\s*[\]\}\)]\s*/i;
    // A quote / order / invoice reference is a far stronger thread key than a subject.
    var REF = /\b(QT\d{3,}|SO\d{3,}|INV\d{6,}|OPP\d{3,})\b/i;

    function cut(s, n) { var a = Array.from(String(s == null ? '' : s)); return a.length > n ? a.slice(0, n).join('') : a.join(''); }
    function norm(s) {
        s = String(s || '');
        for (var i = 0; i < 10; i++) {
            var s2 = s.replace(PREFIX, '').replace(TAG, '');
            if (s2 === s) break;
            s = s2;
        }
        return cut(s.toLowerCase().replace(/\s+/g, ' ').trim(), 55);
    }
    function threadkey(m) {
        var r = REF.exec(m.subject || '');
        return m.entity + '\u0001' + (r ? 'ref:' + r[1].toUpperCase() : norm(m.subject));
    }

    // Built at runtime (not as a literal) so an engine without Unicode property escapes
    // falls back instead of failing to load the whole script.
    var EMAIL_RE;
    try { EMAIL_RE = new RegExp('[\\p{L}\\p{N}_.+-]+@[\\p{L}\\p{N}_-]+\\.[\\p{L}\\p{N}_.]{2,}', 'gu'); }
    catch (e) { EMAIL_RE = /[A-Za-z0-9_.+\-\u00C0-\uFFFF]+@[A-Za-z0-9_\-\u00C0-\uFFFF]+\.[A-Za-z0-9_.\u00C0-\uFFFF]{2,}/g; }
    /** Subjects carry email addresses — customers' and our own shared mailboxes. Mask them. */
    function safe(t) { return String(t || '').replace(EMAIL_RE, '[address]'); }

    function money0(v) {                     // Python f"${v:,.0f}"
        var neg = v < 0 || Object.is(v, -0), r = pyRound(Math.abs(v || 0));
        return '$' + (neg ? '-' : '') + String(r).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }

    // ---------------------------------------------------------- helpers
    function num(v) { return v == null || v === '' ? null : (typeof v === 'number' ? v : Number(v)); }
    function groupBy(list, keyf) {
        var m = new Map();
        list.forEach(function (x) { var k = keyf(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); });
        return m;
    }
    function sortBy(list, keyf, desc) {     // stable, like Python sorted(); desc keeps tie order
        return list.slice().sort(function (a, b) {
            var x = keyf(a), y = keyf(b);
            if (x < y) return desc ? 1 : -1;
            if (x > y) return desc ? -1 : 1;
            return 0;
        });
    }
    /** First index in a list sorted by ._et whose ._et >= t. */
    function lowerBound(list, t) {
        var lo = 0, hi = list.length;
        while (lo < hi) { var mid = (lo + hi) >> 1; if (list[mid]._et < t) lo = mid + 1; else hi = mid; }
        return lo;
    }
    /** First index whose ._et > t. */
    function upperBound(list, t) {
        var lo = 0, hi = list.length;
        while (lo < hi) { var mid = (lo + hi) >> 1; if (list[mid]._et <= t) lo = mid + 1; else hi = mid; }
        return lo;
    }

    function pct(vals, thr) {
        var v = vals.filter(function (x) { return x != null; });
        if (!v.length) return null;
        return pyRound(v.filter(function (x) { return x <= thr; }).length / v.length * 100);
    }

    // =====================================================================
    //  compute(data, opts) -> observations shared by every person's page
    // =====================================================================
    function compute(data, opts) {
        var today = opts.today;                               // 'YYYY-MM-DD' (ET)
        var WEEKS = opts.weeks || weeksEnding(today);
        var toEt = opts.fixedUtcOffset ? utcToEtFixed : utcToEtDst;
        // The last moment the data can see. A response window that has not elapsed
        // before this cannot be scored as a miss — it has not had its time yet.
        var CUTOFF = P(opts.dataCutoff);
        var NOW = P(opts.now);                                 // open-backlog clock
        var AGE_FROM = P(opts.quoteAgeFrom || today);

        function weekof(ms) {
            var k = iso(ms);
            for (var i = 0; i < WEEKS.length; i++) if (WEEKS[i][0] <= k && k <= WEEKS[i][1]) return i;
            return null;
        }
        function weekofD(s) {
            for (var i = 0; i < WEEKS.length; i++) if (WEEKS[i][0] <= s && s <= WEEKS[i][1]) return i;
            return null;
        }

        // ---- normalise ids (SuiteQL may hand them back as strings) ----
        var msgs = (data.messages || []).map(function (m) {
            return { id: num(m.id), author: num(m.author), entity: num(m.entity), activity: num(m.activity),
                transaction: num(m.transaction), incoming: m.incoming, subject: m.subject, msgdate: m.msgdate };
        });
        var cases = (data.cases || []).map(function (c) {
            return { id: num(c.id), casenumber: c.casenumber, title: c.title, company: num(c.company),
                assigned: num(c.assigned), status: num(c.status), category: num(c.category),
                created: c.created, closed: c.closed };
        });
        var calls = (data.calls || []).map(function (c) {
            return { id: num(c.id), owner: num(c.owner), assigned: num(c.assigned), company: num(c.company),
                title: c.title, created: c.created, issue_cat: num(c.issue_cat), action: num(c.action),
                aiproc: c.aiproc, sent_end: num(c.sent_end) };
        });
        var custs = (data.customers || []).map(function (c) {
            return { id: num(c.id), salesrep: num(c.salesrep), entitystatus: num(c.entitystatus), created: c.created,
                firstorder: c.firstorder || null, hvtflag: c.hvtflag };
        });
        var quotes = (data.quotes || []).map(function (q) {
            return { id: num(q.id), tranid: q.tranid, entity: num(q.entity), employee: num(q.employee),
                status: q.status, foreigntotal: num(q.foreigntotal), created: q.created };
        });
        var opps = (data.opps || []).map(function (o) {
            return { id: num(o.id), entity: num(o.entity), employee: num(o.employee), created: o.created };
        });
        var orders = (data.orders || []).map(function (o) {
            return { id: num(o.id), tranid: o.tranid, entity: num(o.entity), employee: num(o.employee),
                status: o.status, foreigntotal: num(o.foreigntotal), trandate: o.trandate, created: o.created };
        });
        var open = (data.openCases || []).map(function (c) {
            return { id: num(c.id), company: num(c.company), assigned: num(c.assigned), status: num(c.status),
                title: c.title, created: c.created, touched: c.touched, out_n: num(c.out_n),
                in_n: num(c.in_n), last_out_utc: c.last_out_utc, last_in_utc: c.last_in_utc };
        });

        var spamCases = {};
        cases.forEach(function (c) { if (c.category === 8 || c.status === 10) spamCases[c.id] = 1; });

        // ============================================ 1. EMAIL RESPONSE
        // Thread engine: each inbound customer email -> next outbound from a rep,
        // wherever it was filed. Consecutive inbounds collapse into one clock.
        msgs.forEach(function (m) { m._et = toEt(P(m.msgdate)); });
        msgs = sortBy(msgs, function (m) { return m._et; });

        var threads = groupBy(msgs.filter(function (m) { return m.entity; }), threadkey);
        var em = [];
        threads.forEach(function (ms, key) {
            var ent = ms[0].entity, i = 0;
            while (i < ms.length) {
                var m = ms[i];
                if (m.incoming !== 'T') { i++; continue; }
                var cl = classify(m.subject), keep = cl[0];
                if (m.activity != null && spamCases[m.activity]) keep = false;   // team marked it spam
                var j = i;
                while (j + 1 < ms.length && ms[j + 1].incoming === 'T') j++;
                var reply = null, off = null;
                for (var k = j + 1; k < ms.length; k++) {
                    var n = ms[k];
                    if (n.incoming === 'T') break;
                    if (AUTOMATION[n.author]) continue;
                    if (isOOO(n.subject)) continue;            // an auto-reply is not a reply
                    if (REP[n.author]) { reply = n; break; }
                    off = off || n;
                }
                if (keep) {
                    var start = clockStart(m._et);
                    em.push({
                        kind: 'email', cust: ent, subject: m.subject, in_at: fmtMin(m._et),
                        week: weekof(m._et), rep: reply ? REP[reply.author] : null,
                        mins: reply ? bmin(start, reply._et) : null,
                        filed: reply ? (reply.activity ? 'case' : reply.transaction ? 'order/quote' : 'customer record') : null,
                        off_roster: !!(off && !reply), msgid: m.id, _t: m._et,
                        'case': reply ? reply.activity : (m.activity || null),
                        tran: reply ? reply.transaction : (m.transaction || null)
                    });
                }
                i = j + 1;
            }
        });

        // Second pass — coverage. A reply under a new subject breaks the thread key
        // while the customer plainly heard back; re-check against that customer's
        // whole outbound stream within two business days, and LABEL it.
        var outByCust = groupBy(msgs.filter(function (m) {
            return m.incoming === 'F' && m.entity && !AUTOMATION[m.author];
        }), function (m) { return m.entity; });

        em.forEach(function (o) {
            if (o.mins != null) { o.outcome = 'answered'; return; }
            var t = o._t, cs = clockStart(t);
            // Same result as filtering the whole stream: it is sorted by time and business
            // minutes never shrink as time moves on, so stop at the first one past 960.
            var stream = outByCust.get(o.cust) || [], later = [];
            for (var x = lowerBound(stream, t); x < stream.length; x++) {
                if (bmin(cs, stream[x]._et) > 960) break;
                later.push(stream[x]);
            }
            var rr = null;
            for (var q = 0; q < later.length; q++) if (REP[later[q].author]) { rr = later[q]; break; }
            if (rr) {
                o.outcome = 'answered_other_thread'; o.rep_other = REP[rr.author];
                o.other_mins = pyRound(bmin(cs, rr._et));
            } else if (later.length) {
                var first = later[0];
                if (COLLEAGUE[first.author]) {
                    o.outcome = 'answered_colleague'; o.by = COLLEAGUE[first.author];
                    o.colleague_mins = pyRound(bmin(cs, first._et));
                } else o.outcome = 'answered_off_roster';
                o.off_id = first.author;
            } else o.outcome = 'no_reply';
        });
        // Who is holding the conversation: the last roster rep to write to that
        // customer BEFORE the inbound arrived.
        var repOutByCust = new Map();
        outByCust.forEach(function (v, k) { repOutByCust.set(k, v.filter(function (m) { return REP[m.author]; })); });
        em.forEach(function (o) {
            var prior = repOutByCust.get(o.cust) || [], n = upperBound(prior, o._t);
            o.held_by = n ? REP[prior[n - 1].author] : null;
        });

        // ============================================ 2. TICKETS
        var byCase = groupBy(msgs.filter(function (m) { return m.activity; }), function (m) { return m.activity; });
        var tk = [];
        cases.forEach(function (c) {
            if (c.category === 8 || c.status === 10) return;              // spam
            var created = P(c.created);                                   // supportcase is ET
            var w = weekof(created);
            if (w == null) return;
            var cl = classify(c.title);
            var repOut = (byCase.get(c.id) || []).filter(function (m) {
                return m.incoming === 'F' && REP[m.author] && !isOOO(m.subject);
            });
            var first = repOut.length ? repOut[0]._et : null;
            var start = clockStart(created);
            tk.push({
                kind: 'ticket', id: c.id, no: c.casenumber, title: c.title, cust: c.company, week: w,
                in_denom: cl[0], why_out: cl[0] ? null : cl[1], assigned: REP[c.assigned] || null,
                rep: repOut.length ? REP[repOut[0].author] : null,
                reply_mins: first != null ? bmin(start, first) : null,
                created: cut(c.created, 16),
                resolve_mins: c.closed ? bmin(start, P(c.closed)) : null,
                closed: !!c.closed
            });
        });

        // ============================================ 3. LEADS
        // CONTACT = a logged call or an outbound email from a rep. Nothing else.
        // Voicemails ARE contact here (the lead heard from us) but never sentiment.
        var VOICEMAIL = /voicemail|voice mail|no conversation|no answer|left (a )?message|lvm/i;
        var callTitle = {};
        calls.forEach(function (c) { callTitle[c.id] = c.title || ''; });
        var touch = new Map();
        function push(map, k, v) { if (!map.has(k)) map.set(k, []); map.get(k).push(v); }
        calls.forEach(function (c) {
            if (c.company && REP[c.owner]) push(touch, c.company, ['call', P(c.created), c.id, REP[c.owner]]);
        });
        msgs.forEach(function (m) {
            if (m.incoming === 'F' && m.entity && REP[m.author]) push(touch, m.entity, ['email', m._et, m.id, REP[m.author]]);
        });
        // WORK is not contact. Opps created inside 15 minutes are the web form's
        // round-robin assignment, not a person doing something.
        var work = new Map();
        quotes.forEach(function (q) { if (q.entity && REP[q.employee]) push(work, q.entity, ['quote', P(q.created), q.id, REP[q.employee]]); });
        opps.forEach(function (o) { if (o.entity && REP[o.employee]) push(work, o.entity, ['opportunity', P(o.created), o.id, REP[o.employee]]); });
        work.forEach(function (v, k) { work.set(k, sortBy(v, function (x) { return x[1]; })); });
        touch.forEach(function (v, k) { touch.set(k, sortBy(v, function (x) { return x[1]; })); });
        var qByCust = groupBy(quotes.filter(function (q) { return q.entity; }), function (q) { return q.entity; });

        var ld = [];
        var GRACE = 90 * MIN, AUTO_GAP = 15 * MIN;
        custs.forEach(function (c) {
            var cr = P(c.created), w = weekof(cr);
            if (w == null || c.entitystatus === 22) return;                 // 22 = Spam
            var owner = REP[c.salesrep] || null, start = clockStart(cr);
            var ts = (touch.get(c.id) || []).filter(function (t) { return t[1] >= cr - GRACE; });
            var first = ts.length ? ts[0] : null;
            var ws = (work.get(c.id) || []).filter(function (t) { return t[1] >= cr + AUTO_GAP; });
            var fw = ws.length ? ws[0] : null;
            var qs = sortBy((qByCust.get(c.id) || []).filter(function (q) { return P(q.created) >= cr; }),
                function (q) { return q.created; });
            var elapsed = bmin(start, CUTOFF);
            ld.push({
                kind: 'lead', cust: c.id, week: w, owner: owner,
                web: owner == null,           // rep-less web records are not leads (win rate)
                created: cut(c.created, 16), status: c.entitystatus,
                resp_mins: first ? bmin(start, first[1]) : null,
                resp_by: first ? first[3] : null, resp_type: first ? first[0] : null,
                resp_voicemail: !!(first && first[0] === 'call' && VOICEMAIL.test(callTitle[first[2]] || '')),
                resp_id: first ? first[2] : null, resp_at: first ? fmtMin(first[1]) : null,
                work_mins: fw ? bmin(start, fw[1]) : null, work_type: fw ? fw[0] : null,
                work_id: fw ? fw[2] : null, work_by: fw ? fw[3] : null,
                elapsed: pyRound(elapsed), scorable_1bd: elapsed >= 480, scorable_2bd: elapsed >= 960,
                quote_mins: qs.length ? bmin(start, P(qs[0].created)) : null,
                quote_id: qs.length ? qs[0].id : null, quote_no: qs.length ? qs[0].tranid : null
            });
        });

        // ============================================ 4. QUOTES
        // Sent = the outgoing rep email attached to the estimate. Follow-up = any later one.
        var byTran = groupBy(msgs.filter(function (m) {
            return m.transaction && m.incoming === 'F' && REP[m.author];
        }), function (m) { return m.transaction; });
        var qt = quotes.map(function (q) {
            var cr = P(q.created), sends = byTran.get(q.id) || [], sent = sends.length ? sends[0]._et : null;
            return {
                kind: 'quote', id: q.id, no: q.tranid, cust: q.entity, week: weekof(cr),
                rep: REP[q.employee] || null, status: q.status, value: q.foreigntotal || 0,
                created: cut(q.created, 16), send_mins: sent != null ? bmin(clockStart(cr), sent) : null,
                sent: sent != null, followups: Math.max(0, sends.length - 1),
                age_days: Math.round((AGE_FROM - floorDay(cr)) / DAY)
            };
        });

        // ============================================ 5. SALES $
        // The customsearch4450/4451 filter, reproduced to the cent: no Pending
        // Approval (A), Cancelled (C), Closed (H) or Void (X); no blanket SO; rep
        // required; dated by TRANDATE. Status E IS counted.
        var DEAD = { A: 1, C: 1, H: 1, X: 1 };
        var rev = {}, od = [];
        orders.forEach(function (o) {
            if (DEAD[o.status]) return;
            var w = weekofD(o.trandate);
            if (w == null) return;
            var r = REP[o.employee] || null, v = o.foreigntotal || 0;
            if (r) { rev[r] = rev[r] || {}; rev[r][w] = (rev[r][w] || 0) + v; }
            od.push({ kind: 'order', id: o.id, no: o.tranid, cust: o.entity, week: w, rep: r, value: v,
                created: cut(o.created, 16), trandate: o.trandate, status: o.status });
        });

        // New customers: a record whose FIRST EVER order (customer.firstorderdate) falls in
        // the window. Attributed the same way the lead denominator is: customer.salesrep
        // first, then the rep on the first order. High impact is DERIVED (the NetSuite field
        // is unpopulated): first order annualised against the pod's threshold.
        var HVT = { Evergreen: 6000, Mendy: 11000 };
        var firstOrd = {};
        sortBy(od, function (o) { return o.trandate; }).forEach(function (o) { if (!(o.cust in firstOrd)) firstOrd[o.cust] = o; });
        var nc = [];
        custs.forEach(function (c) {
            if (!c.firstorder) return;
            var w = weekof(P(c.firstorder + ' 12:00:00'));
            if (w == null) return;
            var fo = firstOrd[c.id] || null;
            var rep = REP[c.salesrep] || (fo ? fo.rep : null) || null;
            var pod = POD_OF[rep] || null, val = fo ? fo.value : 0;
            nc.push({ kind: 'newcust', cust: c.id, week: w, rep: rep, pod: pod, first_order: val,
                web: REP[c.salesrep] == null, order_no: fo ? fo.no : null, order_id: fo ? fo.id : null,
                firstorder: c.firstorder, flagged: c.hvtflag === 'T',
                hvt: !!(pod && val * 12 >= HVT[pod]), annualised: val * 12 });
        });

        // ============================================ 6. CALLS
        var cl6 = [];
        calls.forEach(function (c) {
            var w = weekof(P(c.created));
            if (w == null) return;
            if (String(c.title || '').trim().toLowerCase() === 'no conversation') return;  // never scored
            var s = c.sent_end;
            cl6.push({ kind: 'call', id: c.id, week: w, rep: REP[c.owner] || REP[c.assigned] || null,
                cust: c.company, sent: s, positive: s === 1, negative: s === -1, scored: s != null,
                issue: c.issue_cat, title: cut(c.title || '', 60) });
        });
        // the AI-coverage and commitments rows read the same calls on the primary-id map
        var rich = calls.map(function (c) {
            var k = iso(P(c.created)), wk = null;
            for (var i = 0; i < WEEKS.length; i++) if (WEEKS[i][0] <= k && k <= WEEKS[i][1]) { wk = i; break; }
            return { id: c.id, created: c.created, title: c.title, action: c.action, aiproc: c.aiproc,
                _rep: RID[c.owner] || RID[c.assigned] || null, _week: wk };
        });
        var callWhen = {};
        calls.forEach(function (c) { callWhen[c.id] = cut(c.created, 16); });

        // ============================================ open backlog
        // Idle = nothing has happened to the record; unaffected by WHERE a reply was filed.
        open.forEach(function (r) {
            r._who = OWN[r.assigned] || null;
            r._idle = pyRound(bmin(P(r.touched), NOW) / 480, 1);
            r._age = pyRound(bmin(P(r.created), NOW) / 480, 1);
            var o = r.last_out_utc ? toEt(P(r.last_out_utc)) : null;
            var i = r.last_in_utc ? toEt(P(r.last_in_utc)) : null;
            r._ball = !(r.out_n || 0) ? 'no reply on the ticket'
                : (i != null && o != null && i > o) ? 'customer came back'
                    : r.status === 6 ? 'waiting on the customer' : 'with you';
        });

        em.forEach(function (o) { delete o._t; });
        return {
            weeks: WEEKS, email: em, ticket: tk, lead: ld, quote: qt, order: od, call: cl6, newcust: nc,
            rich: rich, callWhen: callWhen, open: open, revenue: rev,
            unanswered: em.filter(function (e) { return e.outcome === 'no_reply' && e.week != null; })
        };
    }

    // =====================================================================
    //  rows — the individual-level scorecard rows (scorecard.py order)
    // =====================================================================
    function DAYF(f) { return function (x) { return cut(x[f] || '', 10); }; }
    function Opct(items, datef, okf) { return items.map(function (x) { return [datef(x), okf(x) ? 1 : 0, 1]; }); }
    function Ocount(items, datef) { return items.map(function (x) { return [datef(x), 1, 0]; }); }
    function Osum(items, datef, amtf) { return items.map(function (x) { return [datef(x), amtf(x), 0]; }); }
    function series(fn) { return [0, 1, 2, 3].map(fn); }

    /**
     * Rows #17i/#17j/#17k. retention is the computed figures, 'pending' while they are
     * still being worked out (the page fills them in by itself), or null if they failed.
     */
    function retentionRows(r, retention) {
        var rows = [];
        var level = REPS.indexOf(r) >= 0 ? 'individual' : (OTHER.indexOf(r) >= 0 ? 'measured' : null);
        if (!level || NO_RETENTION[r]) return rows;
        function add(mid, name, target, unit, weekly, o) {
            o = o || {};
            rows.push({ mid: mid, name: name, target: target, unit: unit, owner: r, level: level,
                weekly: weekly, invert: !!o.invert, detail: o.detail || '', note: o.note || '',
                drill: o.drill || null, obs: o.obs !== undefined ? o.obs : null, mode: o.mode || null });
        }
        if (retention === 'pending') {
            var wait = 'Calculating from NetSuite — this fills in by itself in a moment.';
            add('#17i', 'Retention score', 75, '%', [null, null, null, null], { detail: 'This rep’s own book, on the retention system’s formula.', note: wait });
            add('#17j', 'Proactive check-ins in cadence', 80, '%', [null, null, null, null], { detail: 'Accounts on a proactive rotation whose check-in is on time.', note: wait });
            add('#17k', 'Accounts overdue a reorder', 0, 'count', [null, null, null, null], { detail: 'Accounts overdue a reorder.', note: wait, invert: true });
            return rows;
        }
        var RET = retention || { THIN_BOOK_MIN: 15 };
        // #17 Retention — computed live on the retention system's own rules (process_pod.py,
        // Section 7 Rev 4). Positions, not weekly rates: the four columns repeat one figure.
        var rv = retention && retention.reps ? retention.reps[FULL[r]] : null;
        var dash = [null, null, null, null];
        function rep4(v) { return [v, v, v, v]; }
        if (rv) {
            var live = 'Computed live from NetSuite on the retention system’s own rules — one position as of today, '
                + 'not a weekly rate, so the four columns repeat it rather than pretending to a trend.';
            var D17i = 'Accounts with 2+ orders and revenue in either of the last two years: 40% share of accounts '
                + 'retained + 60% share of last year’s revenue retained. Same formula as the retention dashboard.';
            if (!rv.ma) {
                // An empty book is an empty state, never a score of zero.
                add('#17i', 'Retention score', 75, '%', dash.slice(), { detail: D17i,
                    note: 'No accounts yet — nothing in this book has two orders and revenue in the last two years, '
                        + 'so there is no score to show. That is an empty state, not a result.' });
            } else {
                add('#17i', 'Retention score', 75, '%', rep4(rv.composite), { detail: D17i,
                    note: live + ' ' + rv.ret + ' of ' + rv.ma + ' scored accounts retained.'
                        + (rv.thin ? ' Only ' + rv.ma + ' scored accounts — below ' + RET.THIN_BOOK_MIN
                            + ', one account moves this several points, so it is not comparable with a full book.' : '') });
            }
            var cad = rv.on_rotation ? pyRound(rv.cin / rv.on_rotation * 100) : null;
            add('#17j', 'Proactive check-ins in cadence', 80, '%', rep4(cad), {
                detail: 'Of the accounts on a proactive check-in rotation (Section 7: every 3, 4 or 6 months by tier '
                    + 'and ordering rhythm), the share whose last genuine contact — a logged task or real email, '
                    + 'not order confirmations or AR — is inside that window.',
                note: rv.on_rotation ? live + ' ' + rv.cin + ' of ' + rv.on_rotation + ' accounts on rotation are in cadence.'
                    : 'No accounts on a check-in rotation yet, so there is nothing to measure.' });
            add('#17k', 'Accounts overdue a reorder', 0, 'count', rep4(rv.overdue_n), {
                detail: 'Accounts past their expected reorder date (median rhythm, or the rep’s own reorder task) by more '
                    + 'than their grace period — the retention system’s Overdue and Significantly Overdue. Snoozed and '
                    + 'transferred accounts are excluded.',
                note: live + (rv.sig_n ? ' ' + rv.sig_n + ' of them significantly overdue.' : ''), invert: true });
        } else {
            var why = 'Not available — the retention figures could not be computed for this rep, so this shows a dash rather than a guess.';
            add('#17i', 'Retention score', 75, '%', dash.slice(), { detail: 'This rep’s own book, on the retention system’s formula.', note: why });
            add('#17j', 'Proactive check-ins in cadence', 80, '%', dash.slice(), { detail: 'Accounts on a proactive rotation whose check-in is on time.', note: why });
            add('#17k', 'Accounts overdue a reorder', 0, 'count', dash.slice(), { detail: 'Accounts overdue a reorder.', note: why, invert: true });
        }

        return rows;
    }

    function rowsFor(r, C, retention, closed) {
        var rows = [];
        var level = REPS.indexOf(r) >= 0 ? 'individual' : (OTHER.indexOf(r) >= 0 ? 'measured' : null);
        if (!level) return rows;
        function add(mid, name, target, unit, weekly, o) {
            o = o || {};
            rows.push({ mid: mid, name: name, target: target, unit: unit, owner: r, level: level,
                weekly: weekly, invert: !!o.invert, detail: o.detail || '', note: o.note || '',
                drill: o.drill || null, obs: o.obs !== undefined ? o.obs : null, mode: o.mode || null });
        }
        var em = C.email, tk = C.ticket, ld = C.lead, cl = C.call, rich = C.rich;

        // #1 Email response within 2 business hours
        add('#1', 'Emails responded to within 2 hours', 100, '%', series(function (w) {
            return pct(em.filter(function (x) { return x.rep === r && x.week === w; }).map(function (x) { return x.mins; }), 120);
        }), {
            obs: Opct(em.filter(function (x) { return x.rep === r && x.mins != null; }), DAYF('in_at'),
                function (x) { return x.mins <= 120; }), mode: 'pct',
            detail: 'Every inbound customer email, threaded by reference number across the ticket, '
                + 'the quote and the order. Machine mail and the Total Wine no-reply list are out '
                + 'of the denominator. An out-of-office auto-reply is not a reply.',
            note: NOTE[r] || ''
        });

        // #2 Ticket first reply within 2 hours — support reps only
        if (TICKET_ROW.indexOf(r) >= 0) {
            var mine2 = tk.filter(function (x) { return x.in_denom && x.assigned === r; });
            add('#2', '% of tickets first reply within 2 hours', 100, '%', series(function (w) {
                return pct(mine2.filter(function (x) { return x.week === w; }).map(function (x) { return x.reply_mins; }), 120);
            }), {
                obs: Opct(mine2.filter(function (x) { return x.reply_mins != null; }), DAYF('created'),
                    function (x) { return x.reply_mins <= 120; }), mode: 'pct',
                detail: 'Tickets assigned to the rep, spam and machine mail excluded, measured from '
                    + 'ticket creation to the first reply logged on that ticket.'
            });
        }

        // #5 Lead to first response within 1 business day
        if (REPS.indexOf(r) >= 0) {
            add('#5', 'Lead to first response within 1 day', 100, '%', series(function (w) {
                return pct(ld.filter(function (x) { return x.owner === r && x.week === w; }).map(function (x) { return x.resp_mins; }), 480);
            }), {
                obs: Opct(ld.filter(function (x) { return x.owner === r && x.resp_mins != null; }), DAYF('created'),
                    function (x) { return x.resp_mins <= 480; }), mode: 'pct',
                detail: 'New lead or prospect record to the first logged call or outbound email on that '
                    + 'account. Leads tagged Spam are excluded.', note: NOTE[r] || ''
            });
        }

        // #12i Sales $ — not for Taylor, Gianna, Sruly (their $ still count in pod/team)
        if (!NO_SALES[r]) {
            add('#12i', 'Sales $', TARGETS[r] == null ? null : TARGETS[r], '$', series(function (w) {
                return pyRound((C.revenue[r] || {})[w] || 0);
            }), {
                obs: Osum(C.order.filter(function (x) { return x.rep === r; }), DAYF('trandate'),
                    function (x) { return x.value; }), mode: 'sum',
                detail: 'Approved sales orders dated in the week by this rep, on the '
                    + 'customsearch4450 filter.', note: NOTE[r] || ''
            });
        }

        // #15a / #15n Call sentiment
        add('#15a', '% of positive calls', 60, '%', series(function (w) {
            var c = cl.filter(function (x) { return x.rep === r && x.week === w && x.scored; });
            return c.length ? pyRound(c.filter(function (x) { return x.positive; }).length / c.length * 100) : null;
        }), {
            obs: Opct(cl.filter(function (x) { return x.rep === r && x.scored; }),
                function (x) { return cut(C.callWhen[x.id] || '', 10); }, function (x) { return x.positive; }), mode: 'pct',
            detail: 'AI-scored customer sentiment at the end of the call. Voicemails and no-answers '
                + 'are excluded — they can never score well.', note: NOTE[r] || ''
        });
        add('#15n', 'Calls that ended negative', 0, 'count', series(function (w) {
            return cl.filter(function (x) { return x.rep === r && x.week === w && x.negative; }).length;
        }), {
            obs: Ocount(cl.filter(function (x) { return x.rep === r && x.negative; }),
                function (x) { return cut(C.callWhen[x.id] || '', 10); }), mode: 'count',
            detail: 'Calls the AI scored as ending on a negative note. Not a verdict on the rep — '
                + 'some calls are a customer arriving angry about something that happened '
                + 'upstream. Each one is worth opening, which is what the list is for. Read it '
                + 'with the AI-coverage row: an unscored call cannot show up here.',
            drill: 'calls_negative', invert: true, note: NOTE[r] || ''
        });

        // #15c AI coverage — the integrity check under the sentiment rows
        add('#15c', 'AI coverage of logged calls', 100, '%', series(function (w) {
            var c = rich.filter(function (x) { return x._rep === r && x._week === w; });
            return c.length ? pyRound(c.filter(function (x) { return x.aiproc === 'T'; }).length / c.length * 100) : null;
        }), {
            obs: Opct(rich.filter(function (x) { return x._rep === r && x._week != null; }), DAYF('created'),
                function (x) { return x.aiproc === 'T'; }), mode: 'pct',
            detail: 'Share of this rep’s logged calls the AI actually scored. This row exists '
                + 'because the sentiment rows above are silent about it: an unscored call is '
                + 'not a neutral call, it is a call with no opinion, and a rep with low '
                + 'coverage looks clean for the wrong reason. Read the sentiment row only as '
                + 'far as this one supports it.',
            drill: 'ai_unscored', note: NOTE[r] || ''
        });

        // #16 Commitments the AI heard on a call — not for Taylor, Gianna, Sruly
        if (!NO_COMMITMENTS[r]) {
            add('#16', 'Commitments made on calls', null, 'count', series(function (w) {
                return rich.filter(function (x) { return x._rep === r && x._week === w && ACT[x.action]; }).length;
            }), {
                obs: Ocount(rich.filter(function (x) { return x._rep === r && ACT[x.action]; }), DAYF('created')),
                mode: 'count',
                detail: 'Calls where the AI heard a concrete commitment — a follow-up, a credit, a '
                    + 'replacement, an operations review. Not a score: a list of what was promised, '
                    + 'so the L10 can ask whether it happened. Closing these is not yet tracked '
                    + 'anywhere, which is the honest gap.',
                drill: 'commitments'
            });
        }

        retentionRows(r, retention).forEach(function (x) { rows.push(x); });

        // #18 Open tickets untouched over 10 business days — a live position
        if (TICKET_HOLDERS.indexOf(r) >= 0) {
            var n = C.open.filter(function (x) { return x._who === r && x._idle > STALE; }).length;
            add('#18', 'Open tickets untouched over ' + STALE + ' business days', 0, 'count', [n, n, n, n], {
                detail: 'Tickets assigned to this person that are still open and that nobody has '
                    + 'touched in more than ' + STALE + ' business days. Lower is better; zero is a clean '
                    + 'queue. This counts movement on the record, not messages, so it is unaffected '
                    + 'by a reply being filed on the quote or the order instead of the ticket.',
                drill: 'open_stale', invert: true,
                note: 'A live snapshot of the queue as it stands, not a weekly rate, so the four '
                    + 'columns repeat one figure rather than pretending to a trend.'
            });
        }

        // A closure week is blank, not zero.
        rows.forEach(function (row) { closed.forEach(function (w) { row.weekly[w] = null; }); });
        return rows;
    }

    // =====================================================================
    //  queues — only this person's own evidence, plus the lists nobody owns
    // =====================================================================
    function queuesFor(who, C, R, WLAB) {
        // R = resolvers: cname(id), caseNo(id), tranInfo(id) -> {tranid, type}|null, link(kind,id)
        var L = R.link;
        function recordOf(x) {
            if (x['case']) return ['Ticket ' + (R.caseNo(x['case']) || String(x['case'])), L('case', x['case'])];
            if (x.tran) {
                var t = R.tranInfo(x.tran);
                if (t && t.tranid) return [t.tranid, L(t.type ? 'type:' + t.type : (String(t.tranid).indexOf('SO') === 0 ? 'order' : 'quote'), x.tran)];
                return ['Quote/order ' + x.tran, L('any', x.tran)];
            }
            return ['No ticket — customer record', L('cust', x.cust)];
        }
        var q = {}, uo = {};
        var un = C.unanswered.filter(function (x) { return x.week != null; });
        var tkOwner = {};
        C.ticket.forEach(function (t) { tkOwner[t.id] = t.assigned; });
        // Yours if it sits on a ticket assigned to you, or you were the last to write to them.
        var mine = un.filter(function (x) {
            return (x['case'] && tkOwner[x['case']] === who) || x.held_by === who;
        });
        q.unanswered = {
            title: 'Customer email with no reply — yours to pick up',
            why: 'Inbound mail with nothing going back out, on an account you are holding — '
                + 'either the ticket is assigned to you, or you were the last person to write '
                + 'to that customer. Open each one. Some will turn out to have been answered '
                + 'from Outlook or filed on the quote, which the measurement cannot see; those '
                + 'are worth knowing about too, because the customer record will not show it '
                + 'either.',
            cols: ['Week', 'Received', 'Customer', 'Subject', 'Record', 'Open'],
            rows: sortBy(mine, function (y) { return y.in_at; }, true).map(function (x) {
                var ro = recordOf(x);
                return [WLAB[x.week], x.in_at, R.cname(x.cust), cut(safe(x.subject), 58), ro[0], ro[1]];
            })
        };

        var lu = C.lead.filter(function (x) { return x.owner === who && x.resp_mins == null; });
        q.leads = {
            title: 'Leads you have not contacted',
            why: 'A new lead assigned to you with no call and no outbound email. Contact means '
                + 'the customer heard from you — raising a quote or an opportunity does not count.',
            cols: ['Week', 'Created', 'Lead', 'Any work done?', 'Open'],
            rows: sortBy(lu, function (y) { return y.created; }, true).map(function (x) {
                return [WLAB[x.week], x.created, R.cname(x.cust),
                    x.work_mins != null ? x.work_type + ' raised' : 'nothing yet', L('cust', x.cust)];
            })
        };

        var op = C.open.filter(function (x) { return x._who === who; });
        if (op.length) {
            q.backlog = {
                title: 'Your open tickets',
                why: 'Everything assigned to you that is still open, longest untouched first. '
                    + '"Idle" means nothing has happened to the ticket at all — no reply, no status '
                    + 'change, no note. Some of these will be work you finished and never closed; '
                    + 'those still need closing, because an open ticket is a promise the system '
                    + 'thinks is outstanding. Where it says the customer came back, check before '
                    + 'you trust it — if you answered from the quote or the order, this cannot see it.',
                cols: ['Idle (bd)', 'Age (bd)', 'Opened', 'Status', 'Where the ball is', 'Customer', 'Subject', 'Open'],
                rows: sortBy(op, function (y) { return -y._idle; }).map(function (x) {
                    return [x._idle, x._age, cut(x.created, 10), STN[x.status] != null ? STN[x.status] : x.status,
                        x._ball, R.cname(x.company), cut(safe(x.title), 52), L('case', x.id)];
                })
            };
        }

        var neg = C.call.filter(function (x) { return x.rep === who && x.week != null && x.negative; });
        if (neg.length) {
            q.neg_calls = {
                title: 'Your calls that ended on a negative note',
                why: 'The AI scored the customer as still unhappy at the end of the call. That is '
                    + 'not automatically a mark against you — plenty of these are someone arriving '
                    + 'angry about something that happened upstream. They are here so you can open '
                    + 'them, and so nothing gets closed out while the customer is still annoyed.',
                cols: ['Week', 'Logged', 'Customer', 'Subject', 'Open call'],
                rows: sortBy(neg, function (y) { return y.week; }, true).map(function (x) {
                    return [WLAB[x.week], C.callWhen[x.id] || '', R.cname(x.cust), cut(safe(x.title), 58), L('call', x.id)];
                })
            };
        }
        // AI-coverage gaps are a system issue for Sara, not a rep worklist — not here.

        var mytk = C.ticket.filter(function (x) { return x.assigned === who && x.in_denom; });
        if (mytk.length) {
            var slow = mytk.filter(function (x) { return x.reply_mins != null && x.reply_mins > 120; });
            if (slow.length) q.tk_slow = {
                title: 'Your tickets where the first reply took over 2 business hours',
                why: 'The ticket got an answer, just not inside the target. Sorted slowest '
                    + 'first. Worth a look for a pattern — one bad day reads very differently '
                    + 'from the same type of ticket always running long.',
                cols: ['Week', 'Opened', 'Business hrs to reply', 'Customer', 'Subject', 'Open ticket'],
                rows: sortBy(slow, function (y) { return -y.reply_mins; }).map(function (x) {
                    return [WLAB[x.week], cut(x.created, 16), pyRound(x.reply_mins / 60, 1),
                        R.cname(x.cust), cut(safe(x.title), 52), L('case', x.id)];
                })
            };
            var nore = mytk.filter(function (x) { return x.reply_mins == null; });
            if (nore.length) q.tk_noreply = {
                title: 'Your tickets with no reply logged on the ticket',
                why: 'Nothing was filed against these tickets. Plenty will have been answered '
                    + 'from Outlook or on the quote — that is exactly the point of showing '
                    + 'them to you rather than scoring you on them. Where you did answer, the '
                    + 'fix is to reply from the ticket so it is on the record; where you did '
                    + 'not, it is still open on the customer’s side.',
                cols: ['Week', 'Opened', 'Customer', 'Subject', 'Open ticket'],
                rows: sortBy(nore, function (y) { return y.created; }, true).map(function (x) {
                    return [WLAB[x.week], cut(x.created, 16), R.cname(x.cust), cut(safe(x.title), 58), L('case', x.id)];
                })
            };
            var sres = mytk.filter(function (x) { return x.resolve_mins != null && x.resolve_mins > 960; });
            if (sres.length) q.tk_slowclose = {
                title: 'Your tickets that took more than 2 business days to close',
                why: 'Closed, but outside the resolution target. Some of this is genuinely '
                    + 'waiting on a customer or on production; the list is here so the slow '
                    + 'ones can be told apart from the stuck ones.',
                cols: ['Week', 'Opened', 'Business days to close', 'Customer', 'Subject', 'Open ticket'],
                rows: sortBy(sres, function (y) { return -y.resolve_mins; }).map(function (x) {
                    return [WLAB[x.week], cut(x.created, 16), pyRound(x.resolve_mins / 480, 1),
                        R.cname(x.cust), cut(safe(x.title), 52), L('case', x.id)];
                })
            };
            var ct = mytk.filter(function (x) { return CATCHALL[x.cust]; });
            if (ct.length) q.tk_catchall = {
                title: 'Your tickets sitting on a catch-all customer record',
                why: 'These are on the Anonymous or Royal Bag record rather than the real '
                    + 'customer, because NetSuite could not match the sender to a contact. '
                    + 'Nothing you did — but while a ticket sits on a bucket, a reply filed '
                    + 'anywhere other than that exact ticket cannot be matched back to it, so '
                    + 'these can never be scored fairly either way. Reassigning one to the '
                    + 'right customer fixes it for good.',
                cols: ['Week', 'Opened', 'Customer', 'Subject', 'Open ticket'],
                rows: sortBy(ct, function (y) { return y.created; }, true).map(function (x) {
                    return [WLAB[x.week], cut(x.created, 16), R.cname(x.cust), cut(safe(x.title), 58), L('case', x.id)];
                })
            };
        }

        // ---- nobody owns these: identical on every file ----
        var nolead = C.lead.filter(function (x) { return x.week != null && x.owner == null && x.resp_mins == null; });
        if (nolead.length) uo.u_leads = {
            title: 'Leads that arrived with no rep on them',
            why: 'A lead with no sales rep cannot be chased, because nobody is accountable '
                + 'for it. These are not assigned to you — they are here because they are '
                + 'assigned to no one, and they will sit until somebody claims them.',
            cols: ['Week', 'Created', 'Lead', 'Any work done?', 'Open'],
            rows: sortBy(nolead, function (y) { return y.created; }, true).map(function (x) {
                return [WLAB[x.week], x.created, R.cname(x.cust),
                    x.work_mins != null ? x.work_type + ' raised' : 'nothing at all', L('cust', x.cust)];
            })
        };
        var noown = C.open.filter(function (x) { return x.assigned == null; });
        if (noown.length) uo.u_tickets = {
            title: 'Open tickets with nobody assigned',
            why: 'Open, ageing, and belonging to no one. Claim anything here that is yours — '
                + 'the longer it sits the more likely the customer has already chased it '
                + 'somewhere else.',
            cols: ['Idle (bd)', 'Age (bd)', 'Opened', 'Status', 'Where the ball is', 'Customer', 'Subject', 'Open'],
            rows: sortBy(noown, function (y) { return -y._idle; }).map(function (x) {
                return [x._idle, x._age, cut(x.created, 10), STN[x.status] != null ? STN[x.status] : x.status,
                    x._ball, R.cname(x.company), cut(safe(x.title), 52), L('case', x.id)];
            })
        };
        var noheld = un.filter(function (x) { return !x.held_by && !(x['case'] && tkOwner[x['case']]); });
        if (noheld.length) uo.u_email = {
            title: 'Unanswered email on accounts nobody is holding',
            why: 'Inbound mail with no reply, where the ticket is unassigned AND nobody on '
                + 'the team has written to that customer before. There is no obvious owner, '
                + 'which is exactly why these go unanswered longest.',
            cols: ['Week', 'Received', 'Customer', 'Subject', 'Record', 'Open'],
            rows: sortBy(noheld, function (y) { return y.in_at; }, true).map(function (x) {
                var ro = recordOf(x);
                return [WLAB[x.week], x.in_at, R.cname(x.cust), cut(safe(x.subject), 58), ro[0], ro[1]];
            })
        };

        var qs = C.quote.filter(function (x) { return x.rep === who && x.week != null && !x.sent; });
        q.quotes_unsent = {
            title: 'Quotes you raised that never went out',
            why: 'The quote exists in NetSuite but no email carrying it reached the customer. '
                + 'Work that was done and did not land.',
            cols: ['Week', 'Quote', 'Created', 'Value', 'Age (days)', 'Open'],
            rows: sortBy(qs, function (y) { return y.created; }, true).map(function (x) {
                return [WLAB[x.week], x.no, x.created, money0(x.value), x.age_days, L('quote', x.id)];
            })
        };
        var fu = C.quote.filter(function (x) { return x.rep === who && x.week != null && x.sent && x.followups === 0; });
        q.quotes_nofollow = {
            title: 'Quotes you sent with no follow-up',
            why: 'It reached the customer and nothing went out after it.',
            cols: ['Week', 'Quote', 'Created', 'Value', 'Open'],
            rows: sortBy(fu, function (y) { return y.created; }, true).map(function (x) {
                return [WLAB[x.week], x.no, x.created, money0(x.value), L('quote', x.id)];
            })
        };
        return { mine: q, unowned: uo };
    }

    /** Ids the page will show, so names/case numbers/transaction numbers can be
     *  looked up for just those (the customer table is ~21,700 rows). */
    function referencedIds(who, C) {
        var R = { cname: function (i) { ids.cust[i] = 1; return ''; },
            caseNo: function (i) { ids['case'][i] = 1; return ''; },
            tranInfo: function (i) { ids.tran[i] = 1; return null; },
            link: function () { return ''; } };
        var ids = { cust: {}, 'case': {}, tran: {} };
        queuesFor(who, C, R, ['', '', '', '']);
        return { cust: Object.keys(ids.cust).map(Number), 'case': Object.keys(ids['case']).map(Number),
            tran: Object.keys(ids.tran).map(Number) };
    }

    // =====================================================================
    //  the leakage gate — one person per page
    // =====================================================================
    /** Every per-rep page may name only that rep. Mask, never loosen. */
    function leakGate(who, pay) {
        var masked = 0;
        var needles = [];
        // Allowed names: the person, plus their pod if they lead it (check_leakage.py's rule).
        var p = POD_OF[who], allowed = (p && PODS[p].lead === who) ? PODS[p].members : [who];
        EVERYONE.forEach(function (k) {
            if (allowed.indexOf(k) >= 0) return;
            var full = FULL[k], parts = full.split(' ');
            [full, parts[0], parts[parts.length - 1]].forEach(function (n) { needles.push(n); });
        });
        var re = new RegExp('\\b(' + needles.map(function (n) {
            return n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        }).join('|') + ')\\b', 'g');
        function scrub(v) {
            if (typeof v === 'string') {
                var s = v.replace(EMAIL_RE, function () { masked++; return '[address]'; });
                if (s.indexOf('http') !== 0) s = s.replace(re, function () { masked++; return '[colleague]'; });
                return s;
            }
            if (Array.isArray(v)) return v.map(scrub);
            if (v && typeof v === 'object') {
                var o = {};
                Object.keys(v).forEach(function (k) { o[k] = scrub(v[k]); });
                return o;
            }
            return v;
        }
        ['queues', 'unowned'].forEach(function (k) { pay[k] = scrub(pay[k]); });
        Object.keys(pay.members || {}).forEach(function (m) { pay.members[m].queues = scrub(pay.members[m].queues); });
        var bad = pay.individual.some(function (r) { return r.owner !== who; })
            || (pay.pod || []).some(function (r) { return r.owner !== who; })
            || Object.keys(pay.members || {}).some(function (m) {
                return allowed.indexOf(m) < 0 || pay.members[m].rows.some(function (r) { return r.owner !== m; });
            });
        return { masked: masked, ownershipOk: !bad };
    }


    /**
     * The pod lead's pod rows (scorecard.py, level 'pod'), in scorecard order:
     * #6 #10 #13 #13b #9 #12 #17 #17b #17c #18p #18q. Owner is the lead.
     */
    function podRows(lead, C, retention, closed) {
        var p = POD_OF[lead];
        if (!p || PODS[p].lead !== lead) return [];
        var mem = PODS[p].members, rows = [];
        function inPod(r) { return mem.indexOf(r) >= 0; }
        function add(mid, name, target, unit, weekly, o) {
            o = o || {};
            rows.push({ mid: mid, name: name, target: target, unit: unit, owner: lead, level: 'pod',
                weekly: weekly, invert: !!o.invert, detail: o.detail || '', note: o.note || '',
                drill: o.drill || null, obs: o.obs !== undefined ? o.obs : null, mode: o.mode || null });
        }
        var ld = C.lead, qt = C.quote, nc = C.newcust;

        add('#6', p + ' pod — % of quotes sent within 2 days', 60, '%', series(function (w) {
            return pct(ld.filter(function (x) { return inPod(x.owner) && x.week === w; }).map(function (x) { return x.quote_mins; }), 960);
        }), { obs: Opct(ld.filter(function (x) { return inPod(x.owner) && x.quote_mins != null; }), DAYF('created'),
                function (x) { return x.quote_mins <= 960; }), mode: 'pct',
            detail: 'Lead created to the quote reaching the customer. Counts the whole pod’s output under the pod lead.' });

        add('#10', p + ' pod — quote follow-ups completed', 60, '%', series(function (w) {
            var qs = qt.filter(function (x) { return inPod(x.rep) && x.week === w && x.sent; });
            return qs.length ? pyRound(qs.filter(function (x) { return x.followups >= 1; }).length / qs.length * 100) : null;
        }), { obs: Opct(qt.filter(function (x) { return inPod(x.rep) && x.sent; }), DAYF('created'),
                function (x) { return x.followups >= 1; }), mode: 'pct',
            detail: 'Of the quotes this pod sent, the share that got at least one further outbound contact on the same quote.',
            drill: 'quotes_nofollow' });

        add('#13', p + ' new customers', p === 'Evergreen' ? 2 : 1, 'count', series(function (w) {
            return nc.filter(function (x) { return inPod(x.rep) && x.week === w; }).length;
        }), { obs: Ocount(nc.filter(function (x) { return inPod(x.rep); }), DAYF('firstorder')), mode: 'count',
            detail: 'A customer whose first ever order landed in the week.', drill: 'newcust' });

        add('#13b', p + ' new high-impact customers', 1, 'count', series(function (w) {
            return nc.filter(function (x) { return inPod(x.rep) && x.week === w && x.hvt; }).length;
        }), { obs: Ocount(nc.filter(function (x) { return inPod(x.rep) && x.hvt; }), DAYF('firstorder')), mode: 'count',
            detail: 'First order annualised against this pod’s threshold (' + (p === 'Evergreen' ? '$6,000' : '$11,000') + ').',
            note: 'DERIVED. The high-impact field is unset on 790 of 791 customer records and estimated budget is empty, '
                + 'so this cannot be read from NetSuite — it is inferred from first-order size. Marking the 141 back-fill '
                + 'accounts would make it real.', drill: 'newcust_hvt' });

        add('#9', p + ' win rate', 20, '%', series(function (w) {
            var leadsIn = ld.filter(function (x) { return inPod(x.owner) && x.week === w && !x.web; }).length;
            var conv = nc.filter(function (x) { return inPod(x.rep) && x.week === w && !x.web; }).length;
            return leadsIn ? pyRound(conv / leadsIn * 100) : null;
        }), { detail: 'Conversions this week ÷ leads received this week, as two independent counts — the conversions '
                + 'need not come from this week’s leads. Rep-less web and phone records are excluded from both halves.' });

        add('#12', p + ' pod Sales $', TARGETS[lead] == null ? null : TARGETS[lead], '$', series(function (w) {
            var t = 0;
            mem.forEach(function (m) { t += (C.revenue[m] || {})[w] || 0; });
            return pyRound(t);
        }), { obs: Osum(C.order.filter(function (x) { return inPod(x.rep); }), DAYF('trandate'), function (x) { return x.value; }),
            mode: 'sum',
            detail: 'Approved sales orders dated in the week by anyone in the pod. Pending approval, cancelled, voided and '
                + 'blanket orders excluded — the same filter as saved search customsearch4450, reproduced to the cent.' });

        podRetentionRows(lead, retention).forEach(function (r) { rows.push(r); });

        var po = C.open.filter(function (x) { return inPod(x._who); });
        var BACK = 'A live snapshot of the queue as it stands, not a weekly rate, so the four columns repeat one figure '
            + 'rather than pretending to a trend.';
        var nStale = po.filter(function (x) { return x._idle > STALE; }).length;
        add('#18p', p + ' pod — open tickets untouched over ' + STALE + ' business days', 0, 'count', [nStale, nStale, nStale, nStale], {
            detail: 'Every open ticket held by anyone in the pod that has not moved in more than ' + STALE + ' business days. '
                + po.length + ' of the pod\'s tickets are open in total. Rolled up so the pod lead can see the queue they '
                + 'are accountable for rather than only their own rows.',
            drill: 'open_stale', invert: true, note: BACK });
        var nWait = po.filter(function (x) { return x._ball === 'customer came back' || x._ball === 'no reply on the ticket'; }).length;
        add('#18q', p + ' pod — open tickets where the customer is waiting', null, 'count', [nWait, nWait, nWait, nWait], {
            detail: 'Pod tickets where the last thing on the record came from the customer, or where nothing has gone out at '
                + 'all. A worklist, not a score — a reply filed on the quote or the order is invisible to it, which was '
                + 'measured rather than assumed.',
            drill: 'open_ball_ours', note: BACK });

        rows.forEach(function (row) { closed.forEach(function (w) { row.weekly[w] = null; }); });
        return rows;
    }

    /** #17 / #17b / #17c — the whole pod's book, on the retention system's rules. */
    function podRetentionRows(lead, retention) {
        var p = POD_OF[lead];
        if (!p || PODS[p].lead !== lead) return [];
        var rows = [];
        function add(mid, name, target, unit, weekly, o) {
            o = o || {};
            rows.push({ mid: mid, name: name, target: target, unit: unit, owner: lead, level: 'pod',
                weekly: weekly, invert: !!o.invert, detail: o.detail || '', note: o.note || '',
                drill: null, obs: null, mode: null });
        }
        var D17 = '0.4 × accounts retained + 0.6 × revenue retained, across accounts with two or more orders and revenue '
            + 'in either prior year. The retention system’s own formula, unchanged.';
        var D17b = 'Accounts with a proactive rotation whose check-in is being run on time. Population is only accounts that '
            + 'have a rotation — an account without one is not unmanaged, it is covered by the reorder measure instead.';
        var D17c = 'Accounts past their expected reorder date by more than their grace period — the retention system’s '
            + 'Overdue and Significantly Overdue, across the whole pod. Snoozed and transferred accounts are excluded.';
        var dash = [null, null, null, null];
        if (retention === 'pending' || !retention || !retention.pod) {
            var why = retention === 'pending' ? 'Calculating from NetSuite — this fills in by itself in a moment.'
                : 'Not available — the retention figures could not be computed for this pod, so this shows a dash rather than a guess.';
            add('#17', p + ' pod retention score', 75, '%', dash.slice(), { detail: D17, note: why });
            add('#17b', p + ' pod proactive check-ins in cadence', 80, '%', dash.slice(), { detail: D17b, note: why });
            add('#17c', p + ' pod accounts overdue a reorder', 0, 'count', dash.slice(), { detail: D17c, note: why, invert: true });
            return rows;
        }
        var v = retention.pod, live = 'Computed live from NetSuite on the retention system’s own rules — one position as of '
            + 'today, not a weekly rate, so the four columns repeat it rather than pretending to a trend.';
        function rep4(x) { return [x, x, x, x]; }
        add('#17', p + ' pod retention score', 75, '%', rep4(v.ma ? v.composite : null), { detail: D17,
            note: v.ma ? live + ' ' + v.ret + ' of ' + v.ma + ' scored accounts retained, ' + v.customers + ' customers in the pod.'
                : 'No accounts yet — nothing in this pod has two orders and revenue in the last two years.' });
        var cad = v.on_rotation ? pyRound(v.cin / v.on_rotation * 100) : null;
        add('#17b', p + ' pod proactive check-ins in cadence', 80, '%', rep4(cad), { detail: D17b,
            note: v.on_rotation ? live + ' ' + v.cin + ' of ' + v.on_rotation + ' accounts on rotation are in cadence.'
                : 'No accounts on a check-in rotation yet, so there is nothing to measure.' });
        add('#17c', p + ' pod accounts overdue a reorder', 0, 'count', rep4(v.overdue_n), { detail: D17c,
            note: live + (v.sig_n ? ' ' + v.sig_n + ' of them significantly overdue.' : ''), invert: true });
        return rows;
    }

    /** The whole payload for one person — what personal.py emits as `const D`. */
    function personPayload(who, C, R, retention, asOf) {
        var WLAB = C.weeks.map(weekLabel);
        var cw = closedWeeks(C.weeks);
        var Q = queuesFor(who, C, R, WLAB);
        var pay = {
            me: who, meFull: FULL[who], weeks: WLAB, closedWeeks: cw.idx, asOf: asOf,
            individual: rowsFor(who, C, retention, cw.idx),
            pod: [], podName: null, podMembers: [],
            queues: Q.mine, unowned: Q.unowned, members: {}, solo: true,
            closedWhy: cw.why, weekRanges: C.weeks, span: [C.weeks[0][0], C.weeks[C.weeks.length - 1][1]]
        };
        // A pod lead also sees the pod's rows and a tab per member (personal.py include_pod).
        var p = POD_OF[who];
        if (p && PODS[p].lead === who) {
            pay.pod = podRows(who, C, retention, cw.idx);
            pay.podName = p;
            pay.podMembers = PODS[p].members.filter(function (m) { return m !== who; });
            pay.podMembers.forEach(function (m) {
                pay.members[m] = { name: FULL[m], rows: rowsFor(m, C, retention, cw.idx), queues: queuesFor(m, C, R, WLAB).mine };
            });
            pay.solo = false;
        }
        return pay;
    }

    return {
        // config
        IDS: IDS, REP: REP, FULL: FULL, PODS: PODS, EVERYONE: EVERYONE, EMPLOYEE_TO_REP: EMPLOYEE_TO_REP,
        CATCHALL: CATCHALL, NAME_OVERRIDE: NAME_OVERRIDE, CAL_LAST: CAL.last, CAL_FIRST: CAL.first,
        // clock + window
        P: P, iso: iso, fmtMin: fmtMin, bmin: bmin, clockStart: clockStart, weeksEnding: weeksEnding,
        weekLabel: weekLabel, closedWeeks: closedWeeks, utcToEt: utcToEtDst, pyRound: pyRound, DAY: DAY,
        zone: zone, fmtSec: fmtSec, MIN: MIN,
        // pipeline
        classify: classify, norm: norm, safe: safe,
        compute: compute, rowsFor: rowsFor, queuesFor: queuesFor, referencedIds: referencedIds,
        personPayload: personPayload, leakGate: leakGate, retentionRows: retentionRows,
        podRetentionRows: podRetentionRows, POD_OF: POD_OF
    };
})(CAL);

    // ===================================================================== 4. PAGE
    at('init: retention');
    RET = (function () {

    var DAY = 86400000;
    var INVOICE_MAX_YEAR = 2024, ORDER_MIN_YEAR = 2025;
    var GRACE_FRACTION = 0.20, GRACE_MIN_MONTHS = 0.5, GONE_MONTHS = 12.0;
    var SUSTAINED_GAPS = 2, SUSTAINED_RATIO = 1.30;
    var NEW_CUSTOMER_MONTHS = 6;
    var THIN_BOOK_MIN = 15;
    var TIER_A_MIN_TTM = 8000.0, STRATEGIC_SHARE = 0.10;
    var RHYTHM_WEEKLY_MAX = 2.0, RHYTHM_QUARTERLY_MAX = 6.0;
    // (tier, rhythm) -> interval in months. The touchpoint sequence does not change
    // which accounts are on a rotation or how long their window is, so only the
    // interval is needed for the cadence measure.
    var CADENCE_INTERVAL = {
        'A|weekly_monthly': 3, 'A|quarterly': 4, 'A|episodic': 6, 'A|strategic': 3,
        'B|weekly_monthly': 4, 'B|quarterly': 6
    };
    var RETAINED = { growing: 1, on_track: 1, not_yet_due: 1, 'new': 1, snoozed: 1, transferred: 1 };

    // ---------------------------------------------------------------- helpers
    function pyRound(x, nd) {               // Python round(): half-to-even on the exact binary value
        nd = nd || 0;
        var neg = x < 0, s, dot;
        try { s = Math.abs(x).toFixed(30); } catch (e) { s = Math.abs(x).toFixed(20); }
        dot = s.indexOf('.');
        var keep = s.slice(0, dot) + s.slice(dot + 1, dot + 1 + nd), rest = s.slice(dot + 1 + nd), up;
        if (rest[0] > '5') up = true; else if (rest[0] < '5') up = false;
        else if (/[1-9]/.test(rest.slice(1))) up = true; else up = (+keep[keep.length - 1]) % 2 === 1;
        var d = keep.split('').map(Number);
        if (up) { var i = d.length - 1; while (i >= 0) { if (d[i] === 9) { d[i] = 0; i--; } else { d[i]++; break; } } if (i < 0) d.unshift(1); }
        var str = d.join(''), v = nd ? +(str.slice(0, str.length - nd) + '.' + str.slice(str.length - nd)) : +str;
        return neg ? -v : v;
    }
    function parseDate(s) {                  // '%m/%d/%Y', '%Y-%m-%d', '%m/%d/%y'
        if (!s) return null;
        s = String(s).trim();
        var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
        if (m) return Date.UTC(+m[3], +m[1] - 1, +m[2]);
        m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
        if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
        m = /^(\d{1,2})\/(\d{1,2})\/(\d{2})$/.exec(s);
        if (m) { var y = +m[3]; return Date.UTC(y < 69 ? 2000 + y : 1900 + y, +m[1] - 1, +m[2]); }
        return null;
    }
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    function ym(ms) { var d = new Date(ms); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1); }
    function ymd(ms) { var d = new Date(ms); return ym(ms) + '-' + pad(d.getUTCDate()); }
    function yearOf(ms) { return new Date(ms).getUTCFullYear(); }
    function monthsDiff(a, b) { return (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7)); }
    function daysBetween(later, earlier) { return Math.floor((later - earlier) / DAY); }   // timedelta.days
    function money(v) { var a = parseFloat(String(v == null ? 0 : v).replace(/,/g, '').replace(/\$/g, '')); return isNaN(a) ? 0 : a; }
    function stripC(s) { return String(s || '').trim().replace(/^C\d+\s+/, ''); }

    // statistics.* — exact enough for these thresholds
    function mean(a) { var s = 0; a.forEach(function (x) { s += x; }); return s / a.length; }
    function median(a) {
        var b = a.slice().sort(function (x, y) { return x - y; }), n = b.length;
        return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2;
    }
    function stdev(a) {                      // sample standard deviation
        var m = mean(a), ss = 0;
        a.forEach(function (x) { ss += (x - m) * (x - m); });
        return Math.sqrt(ss / (a.length - 1));
    }

    // ------------------------------------------------------------ exceptions
    function loadExclusions(list, TODAY) {
        var out = [], rejected = [];
        (list || []).forEach(function (ex) {
            var nm = String(ex.name || '').trim().toLowerCase();
            var until = parseDate(ex.until);
            var type = String(ex.type || 'snooze').trim().toLowerCase() || 'snooze';
            var owner = String(ex.owner || '').trim().toLowerCase();
            var reason = String(ex.reason || '').trim();
            // A snooze needs BOTH a reactivate date and a reason, or it is a note.
            if (type === 'snooze' && (until == null || !reason)) {
                rejected.push({ name: ex.name || '', missing: (until == null ? 'reactivate date' : '')
                    + ((until == null && !reason) ? ' and ' : '') + (!reason ? 'reason' : '') });
                type = 'note';
            }
            if (nm && (type === 'note' || type === 'transferred' || until == null || until > TODAY))
                out.push({ name: nm, until: until, reason: String(ex.reason || ''), type: type, owner: owner });
        });
        return { list: out, rejected: rejected };
    }
    function exMatch(ex, cname, cowner) {
        var cl = String(cname).trim().toLowerCase();
        if (!(cl.indexOf(ex.name) >= 0 || ex.name.indexOf(cl) >= 0)) return false;
        if (ex.owner) {
            var co = String(cowner || '').trim().toLowerCase();
            if (co.indexOf(ex.owner) < 0 && ex.owner.indexOf(co) < 0) return false;
        }
        return true;
    }

    // =====================================================================
    /**
     * @param raw    ns_raw_data.json shape: orders, invoices, activity, contacts,
     *               rep_tasks, exclusions, pod_members
     * @param today  'YYYY-MM-DD' (the retention system's TODAY, midnight)
     */
    function compute(raw, today) {
        var TODAY = parseDate(today), AS_OF = TODAY;
        var EX = loadExclusions(raw.exclusions, TODAY);
        var REP_TASKS = {};
        Object.keys(raw.rep_tasks || {}).forEach(function (k) {
            var d = parseDate(raw.rep_tasks[k]);
            if (d != null) REP_TASKS[String(k).trim().toLowerCase()] = d;
        });
        function repTask(c) { var v = REP_TASKS[String(c).trim().toLowerCase()]; return v === undefined ? null : v; }

        // ---- owner: the rep carrying the most revenue on that name ----
        var ownRev = new Map(), ownCnt = new Map();
        [['invoices', null, INVOICE_MAX_YEAR], ['orders', ORDER_MIN_YEAR, null]].forEach(function (src) {
            (raw[src[0]] || []).forEach(function (row) {
                var d = parseDate(row.date);
                if (d == null) return;
                var y = yearOf(d);
                if (src[2] != null && y > src[2]) return;
                if (src[1] != null && y < src[1]) return;
                var cust = stripC(row.customer);
                if (!cust) return;
                var ow = String(row.owner || '').trim() || '—';
                if (!ownRev.has(cust)) { ownRev.set(cust, new Map()); ownCnt.set(cust, new Map()); }
                ownRev.get(cust).set(ow, (ownRev.get(cust).get(ow) || 0) + money(row.amount));
                ownCnt.get(cust).set(ow, (ownCnt.get(cust).get(ow) || 0) + 1);
            });
        });
        function ownerOf(c) {
            var m = ownRev.get(c);
            if (!m || !m.size) return '—';
            var best = null, br = 0, bc = 0;
            m.forEach(function (rev, ow) {
                var cnt = ownCnt.get(c).get(ow) || 0;
                if (best === null || rev > br || (rev === br && cnt > bc)) { best = ow; br = rev; bc = cnt; }
            });
            return best;
        }

        // ---- transactions ----
        var txns = new Map();
        function addTx(c, d, a) { if (!txns.has(c)) txns.set(c, []); txns.get(c).push({ date: d, amount: a }); }
        (raw.invoices || []).forEach(function (row) {
            var d = parseDate(row.date);
            if (d == null || yearOf(d) > INVOICE_MAX_YEAR || d > AS_OF) return;
            var c = stripC(row.customer);
            if (c) addTx(c, d, money(row.amount));
        });
        (raw.orders || []).forEach(function (row) {
            var d = parseDate(row.date);
            if (d == null || yearOf(d) < ORDER_MIN_YEAR || d > AS_OF) return;
            var c = String(row.customer || '').trim();
            if (c) addTx(c, d, money(row.amount));
        });

        // ---- last genuine contact: logged tasks, then email ----
        var activity = new Map();
        (raw.activity || []).forEach(function (row) {
            var c = String(row.customer || '').trim();
            if (!c) return;
            var d = parseDate(row.last_activity_date || row.duedate);
            if (d != null && d > AS_OF) d = null;
            var ex = activity.get(c);
            if (ex === undefined) activity.set(c, { date: d });
            else if (d != null && (ex.date == null || d > ex.date)) activity.set(c, { date: d });
        });
        (raw.contacts || []).forEach(function (row) {
            var c = String(row.customer || '').trim();
            if (!c) return;
            var d = parseDate(row.date);
            if (d == null || d > AS_OF) return;
            var ex = activity.get(c);
            if (ex === undefined || ex.date == null || d > ex.date) activity.set(c, { date: d });
        });

        // ---- customer state ----
        var monthsElapsed = Math.max(1, new Date(AS_OF).getUTCMonth());   // completed months this year
        var Y0 = yearOf(AS_OF), Y1 = Y0 - 1, Y2 = Y0 - 2;
        var customers = [];
        txns.forEach(function (list, cname) {
            list = list.slice().sort(function (a, b) { return a.date - b.date; });
            var dates = list.map(function (t) { return t.date; }), amounts = list.map(function (t) { return t.amount; });
            var byYear = {}, monthly = new Map();
            list.forEach(function (t) {
                var y = yearOf(t.date), k = ym(t.date);
                byYear[y] = (byYear[y] || 0) + t.amount;
                monthly.set(k, (monthly.get(k) || 0) + t.amount);
            });
            var first = dates[0], last = dates[dates.length - 1], n = dates.length;
            var months = Array.from(new Set(dates.map(ym))).sort();
            var gaps = [];
            for (var i = 0; i < months.length - 1; i++) gaps.push(monthsDiff(months[i], months[i + 1]));
            var avgGap = gaps.length ? mean(gaps) : null;
            var stdGap = gaps.length >= 2 ? stdev(gaps) : 0;
            var cvGap = (avgGap && avgGap > 0 && gaps.length >= 2) ? stdGap / avgGap : 0;
            var ma = Array.from(monthly.values()), cvAmt = 0;
            if (ma.length >= 2) { var mm = mean(ma); cvAmt = mm > 0 ? stdev(ma) / mm : 0; }

            // Median, not mean: one off-cycle order can never shorten the rhythm.
            var rhythm = gaps.length ? median(gaps) : null;
            // A SUSTAINED change moves the rhythm. A single odd gap never does.
            if (gaps.length && gaps.length >= SUSTAINED_GAPS + 1) {
                var recent = gaps.slice(-SUSTAINED_GAPS), older = gaps.slice(0, -SUSTAINED_GAPS);
                var rMed = median(recent), oMed = median(older);
                if (oMed > 0) {
                    var r = rMed / oMed;
                    if (r <= 1 / SUSTAINED_RATIO && Math.max.apply(null, recent) < oMed) rhythm = rMed;
                    else if (r >= SUSTAINED_RATIO && Math.min.apply(null, recent) > oMed) rhythm = rMed;
                }
            }
            var expectedNext = rhythm ? last + rhythm * 30.44 * DAY : null;
            var task = repTask(cname);
            if (task != null) expectedNext = task;      // the rep's own reorder task always wins

            var rY2 = pyRound(byYear[Y2] || 0, 2), rY1 = pyRound(byYear[Y1] || 0, 2), rY0 = pyRound(byYear[Y0] || 0, 2);
            var rAnn = rY0 > 0 ? pyRound((rY0 / monthsElapsed) * 12, 2) : 0;
            var has0 = rY0 > 0;

            // STATUS — late first, then how they are spending.
            var monthsSince = daysBetween(AS_OF, last) / 30.44, status;
            if (n < 2) {
                status = daysBetween(AS_OF, first) <= NEW_CUSTOMER_MONTHS * 30.44 ? 'new' : 'one_time';
            } else {
                var g = rhythm ? rhythm : 3.0;
                var due = expectedNext != null ? expectedNext : last + g * 30.44 * DAY;
                var late = daysBetween(AS_OF, due) / 30.44;
                var grace = Math.max(GRACE_FRACTION * g, GRACE_MIN_MONTHS);
                if (monthsSince > GONE_MONTHS) status = 'gone';
                else if (late > grace) status = late >= g * 1.5 ? 'significantly_overdue' : 'overdue';
                else if (has0 && rY1 > 0) {
                    var ratio = rAnn / rY1;
                    status = ratio >= 1.15 ? 'growing' : ratio >= 0.70 ? 'on_track' : 'declining';
                } else if (has0) status = 'on_track';
                else status = 'not_yet_due';
            }
            if (months.length >= 3 && cvGap > 1.0 && cvAmt > 1.0 && status !== 'new' && status !== 'one_time')
                status = 'erratic';

            var owner = ownerOf(cname);
            var xfer = null, snooze = null;
            EX.list.forEach(function (ex) {
                if (!exMatch(ex, cname, owner)) return;
                if (ex.type === 'transferred' && !xfer) xfer = ex;
                if (ex.type !== 'note' && !snooze) snooze = ex;
            });
            if (xfer) status = 'transferred';
            if (snooze && snooze.type !== 'note' && snooze.type !== 'transferred') status = 'snoozed';

            var monthlyRaw = {};
            monthly.forEach(function (v, k) { monthlyRaw[k] = pyRound(v, 2); });
            var act = activity.get(cname);
            customers.push({
                name: cname, owner: owner, n_orders: n, status: status,
                rev_y2: rY2, rev_y1: rY1, rev_y0: rY0, rev_ann: rAnn,
                rhythm: rhythm ? pyRound(rhythm, 1) : null,
                expected_next: expectedNext != null ? ymd(expectedNext) : null,
                first_order: ymd(first), monthly: monthlyRaw,
                last_activity: act && act.date != null ? ymd(act.date) : null
            });
        });

        // ---- Section 7: who is on a rotation, and how long is their window ----
        var bookTotal = 0;
        customers.forEach(function (c) { bookTotal += Math.max(c.rev_y1, 0); });
        if (!bookTotal) bookTotal = 1.0;
        var ttmCut = ym(TODAY - 365 * DAY);
        customers.forEach(function (c) {
            var t = 0;
            Object.keys(c.monthly).forEach(function (k) { if (k >= ttmCut) t += c.monthly[k]; });
            c.ttm = pyRound(t, 2);
            c.ctier = c.ttm >= TIER_A_MIN_TTM ? 'A' : 'B';
            var share = Math.max(c.rev_y1, 0) / bookTotal, bucket;
            if (share >= STRATEGIC_SHARE) bucket = 'strategic';
            else if (c.status === 'erratic') bucket = 'episodic';
            else if (!c.rhythm || c.n_orders < 2) bucket = 'episodic';
            else if (c.rhythm <= RHYTHM_WEEKLY_MAX) bucket = 'weekly_monthly';
            else if (c.rhythm <= RHYTHM_QUARTERLY_MAX) bucket = 'quarterly';
            else bucket = 'episodic';
            c.bucket = bucket;
            var parked = c.status === 'snoozed' || c.status === 'transferred' || c.status === 'gone';
            c.interval = parked ? null : (CADENCE_INTERVAL[c.ctier + '|' + bucket] || null);

            // Check-in cadence. "No contact on record" always wins.
            var since = c.last_activity ? daysBetween(TODAY, parseDate(c.last_activity)) / 30.44 : null;
            c.on_rotation = c.interval != null;
            if (since == null) c.cadence = 'no_activity';
            else if (c.interval == null) c.cadence = 'not_scheduled';
            else if (since > c.interval) c.cadence = 'out_of_cadence';
            else c.cadence = 'in_cadence';
        });

        return { customers: customers, rejected: EX.rejected };
    }

    /** compute_view() for one rep's book, plus the rotation counts behind 143 / 182. */
    function view(customers, ownerFull) {
        // ownerFull null = the whole pod (the retention dashboard's '__ALL__' view)
        var key = ownerFull == null ? null : String(ownerFull).trim().toLowerCase();
        var sub = key == null ? customers.slice()
            : customers.filter(function (c) { return String(c.owner || '').trim().toLowerCase() === key; });
        var ma = sub.filter(function (c) { return c.n_orders >= 2 && (c.rev_y2 > 0 || c.rev_y1 > 0); });
        var ret = ma.filter(function (c) { return RETAINED[c.status]; });
        var ap = ma.length ? ret.length / ma.length * 100 : 0;
        var t = 0, r = 0;
        ma.forEach(function (c) { t += c.rev_y1; });
        ret.forEach(function (c) { r += c.rev_y1; });
        var rp = t > 0 ? r / t * 100 : 0;
        function count(f) { return sub.filter(f).length; }
        return {
            composite: pyRound(0.4 * ap + 0.6 * rp, 1),
            ma: ma.length, ret: ret.length, customers: sub.length,
            overdue_n: count(function (c) { return c.status === 'overdue' || c.status === 'significantly_overdue'; }),
            sig_n: count(function (c) { return c.status === 'significantly_overdue'; }),
            cin: count(function (c) { return c.cadence === 'in_cadence'; }),
            cout: count(function (c) { return c.cadence === 'out_of_cadence'; }),
            cno: count(function (c) { return c.cadence === 'no_activity'; }),
            on_rotation: count(function (c) { return c.on_rotation; }),
            thin: ma.length > 0 && ma.length < THIN_BOOK_MIN
        };
    }

    return { compute: compute, view: view, parseDate: parseDate, stripC: stripC, THIN_BOOK_MIN: THIN_BOOK_MIN };
})();
    at('init: page');
    PAGE = (function () {
    var HEAD = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<title>Royal Bag &middot; __TITLE__ &middot; scorecard</title>\n<link rel=\"preconnect\" href=\"https://fonts.googleapis.com\">\n<link rel=\"preconnect\" href=\"https://fonts.gstatic.com\" crossorigin>\n<link href=\"https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500&family=Inter:wght@400;600&display=swap\" rel=\"stylesheet\">\n<style>\n:root{\n --display:\"Space Grotesk\",ui-sans-serif,system-ui,sans-serif;\n --body:\"Inter\",ui-sans-serif,system-ui,-apple-system,sans-serif;\n --paper:#EDF0F3; --card:#FFFFFF; --ink:#101418; --muted:#6E7A87; --faint:#98A3AE;\n --rule:#E1E7EC; --accent:#0F5F63; --accent-soft:#E4EEEE; --radius:14px;\n --good:#0ca30c; --warn:#fab219; --crit:#d03b3b;\n --goodbg:#E8F5E9; --warnbg:#FDF4E0; --critbg:#FBEAEA; --nilbg:#F2F5F7;\n}\n*{box-sizing:border-box}\nbody{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 var(--body);\n padding:32px 22px 70px;-webkit-text-size-adjust:100%}\n.wrap{max-width:1140px;margin:0 auto}\nh1{font-family:var(--display);font-size:26px;font-weight:500;letter-spacing:-.02em;margin:0 0 4px}\n.sub{font-size:13.5px;color:var(--muted);margin:0 0 4px}\n.stamp{font-family:var(--display);font-size:11.5px;letter-spacing:.07em;text-transform:uppercase;\n color:var(--faint);margin-bottom:18px}\nh2{font-family:var(--display);font-size:12.5px;font-weight:500;letter-spacing:.1em;\n text-transform:uppercase;color:var(--muted);margin:26px 0 10px}\nh3{font-family:var(--display);font-size:15px;font-weight:500;letter-spacing:-.01em;margin:0 0 6px}\n.lede{font-size:13.5px;color:var(--muted);margin:0 0 14px;max-width:76ch}\n.card{background:var(--card);border:1px solid var(--rule);border-radius:var(--radius);\n padding:19px 21px 17px;margin-bottom:15px}\n.controls{position:sticky;top:0;z-index:5;background:var(--paper);padding:10px 0 12px;\n display:flex;gap:10px;flex-wrap:wrap;align-items:center;border-bottom:1px solid var(--rule);\n margin-bottom:6px}\nselect,input[type=search]{font:inherit;font-size:13.5px;padding:7px 11px;border:1px solid var(--rule);\n border-radius:9px;background:var(--card);color:var(--ink)}\n.tabs{display:flex;gap:2px;flex-wrap:wrap;margin:18px 0 0;border-bottom:1px solid var(--rule)}\n.tabs button{font-family:var(--display);font-size:12px;font-weight:500;letter-spacing:.08em;\n text-transform:uppercase;padding:10px 15px;border:0;background:none;color:var(--muted);\n cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-1px}\n.tabs button:hover{color:var(--ink)}\n.tabs button[aria-selected=true]{color:var(--accent);border-bottom-color:var(--accent)}\n.hid{display:none}\n.pane{display:none;padding-top:18px}.pane.on{display:block}\n.digctl{display:flex;gap:9px;align-items:center;flex-wrap:wrap;margin:14px 0}\n.digctl select,.digctl input[type=search],.digctl input[type=date]{\n  padding:7px 10px;border:1px solid var(--rule);border-radius:9px;background:var(--card);\n  color:var(--ink);font:inherit;font-size:13px}\n.digctl select{min-width:300px;max-width:100%}\n.digctl input[type=search]{flex:1;min-width:190px}\n.digctl label{font-size:12px;color:var(--muted)}\n.pre button{padding:5px 10px;margin-right:4px;border:1px solid var(--rule);border-radius:8px;\n  background:var(--card);color:var(--muted);font:inherit;font-size:12px;cursor:pointer}\n.pre button[aria-pressed=true]{background:var(--accent);color:#fff;border-color:var(--accent)}\n.dcount{font-size:12px;color:var(--muted);margin-left:auto}\n#dwhy{color:var(--muted);font-size:13.5px;max-width:74ch;margin:.3em 0 1em}\ntable{border-collapse:collapse;width:100%;font-size:13px}\nth,td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--rule);vertical-align:top}\nth{font-size:11px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--faint);\n position:sticky;top:0;background:var(--card)}\ntd.n,th.n{text-align:right;font-variant-numeric:tabular-nums}\ntbody tr:hover{background:var(--nilbg)}\n.big{font-family:var(--display);font-size:33px;font-weight:500;letter-spacing:-.03em;line-height:1.05}\n.lab{font-size:11px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--faint)}\n.foot{font-size:11.5px;color:var(--muted);margin-top:5px}\n.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(168px,1fr));gap:12px;margin:4px 0 6px}\n.tile{background:var(--card);border:1px solid var(--rule);border-radius:var(--radius);padding:16px 18px}\n.pill{display:inline-block;font-size:11px;font-weight:600;padding:2px 8px;border-radius:20px;margin-left:8px}\n.ok{background:var(--goodbg);color:var(--good)} .wa{background:var(--warnbg);color:#8a6100}\n.cr{background:var(--critbg);color:var(--crit)} .nu{background:var(--nilbg);color:var(--faint)}\n.cell{display:inline-block;min-width:56px;text-align:right;padding:3px 8px;border-radius:6px;\n font-variant-numeric:tabular-nums;font-weight:600}\n.note{background:var(--warnbg);border-left:3px solid var(--warn);padding:9px 12px;\n border-radius:0 8px 8px 0;font-size:12.5px;color:var(--muted);margin-top:7px;max-width:76ch}\n.gap{border:1px dashed var(--rule);border-radius:10px;padding:13px 15px;margin:12px 0;\n font-size:13px;color:var(--muted);background:var(--card)}\n.mid{font-size:12px;color:var(--faint)}\na{color:var(--accent)}\na.open{text-decoration:none;font-size:11.5px;padding:3px 9px;border:1px solid var(--rule);\n border-radius:7px;white-space:nowrap;display:inline-block;color:var(--accent)}\na.open:hover{background:var(--accent-soft)}\n.tall{max-height:62vh;overflow:auto;border:1px solid var(--rule);border-radius:var(--radius);\n background:var(--card)}\n.scroll{overflow-x:auto}\n.enter{background:var(--accent-soft);border:1px solid var(--accent);border-radius:var(--radius);\n padding:17px 19px;margin-bottom:16px}\n.enter h3{color:var(--accent)}\n.enter table{font-size:13.5px}\n.enter th{background:transparent}\n.empty{padding:26px;text-align:center;color:var(--faint);font-size:13.5px}\n.credit{margin-top:36px;padding-top:15px;border-top:1px solid var(--rule);\n font-size:12px;color:var(--faint)}\n@media(max-width:700px){body{padding:20px 14px 50px}h1{font-size:21px}.big{font-size:27px}}\n</style></head><body><div class=\"wrap\">\n";
    var JS = "\n<script>\nconst D = __PAYLOAD__;\nconst $ = s => document.querySelector(s);\nconst el = (t,c,x)=>{const n=document.createElement(t);if(c)n.className=c;\n  if(x!==undefined)n.textContent=x;return n;};\n/* The week column to highlight on the All view. Follows the same rule as the\n   default window: the last week that actually had working hours. */\nlet WEEK = D.weeks.length-1;\n\nfunction cls(v,t,u,inv){\n  if(v==null||t==null) return 'nu';\n  if(inv) return v<t?'ok':(v===t?'wa':'cr');\n  if(u==='count') return v>=t?'ok':(v>0?'wa':'cr');\n  if(u==='$') return v>=t?'ok':(v>=t*0.7?'wa':'cr');\n  return v>=t?'ok':(v>=t-15?'wa':'cr');\n}\nfunction fmt(v,u){\n  if(v==null) return '—';\n  if(u==='$') return '$'+Math.round(v).toLocaleString();\n  if(u==='count') return String(v);\n  return v+'%';\n}\n\n/* The numbers to type into Success.co. These follow the date window like everything\n   else, so what you read here is what the rest of the page is showing. */\nfunction enterBox(mount, rows, heading){\n  const box = el('div','enter');\n  const lbl = RANGE ? (RANGE[0]+' to '+RANGE[1]) : D.weeks[WEEK];\n  box.appendChild(el('h3', null, heading));\n  box.appendChild(el('p','lede','These are the figures for '+lbl+\n    '. Type them straight into Success.co.'));\n  const t=el('table'), th=el('thead'), tr=el('tr');\n  ['Measurable','Target','Your number'].forEach((h,i)=>tr.appendChild(el('th',i==2?'n':null,h)));\n  th.appendChild(tr); t.appendChild(th);\n  const tb=el('tbody');\n  rows.forEach(r=>{\n    const row=el('tr');\n    row.appendChild(el('td',null,r.name));\n    row.appendChild(el('td',null,r.target==null?'—':fmt(r.target,r.unit)));\n    const td=el('td','n');\n    const v = RANGE\n      ? (r.obs==null ? null : foldObs(r.obs, r.mode, RANGE[0], RANGE[1]))\n      : r.weekly[WEEK];\n    const sp = el('span','cell '+cls(v,r.target,r.unit,r.invert), fmt(v,r.unit));\n    if(RANGE && r.obs==null)\n      sp.title='A current position, not a weekly rate — it does not rescope to a window.';\n    td.appendChild(sp);\n    row.appendChild(td); tb.appendChild(row);\n  });\n  t.appendChild(tb); box.appendChild(t);\n  mount.appendChild(box);\n}\n\nfunction rowTable(mount, rows){\n  if(!rows.length){ mount.appendChild(el('div','empty','No measurables on this view.')); return; }\n  const t=el('table'), th=el('thead'), tr=el('tr');\n  const heads = RANGE ? ['Measurable','Target', RANGE[0]+' → '+RANGE[1]]\n                      : ['Measurable','Target',...D.weeks];\n  heads.forEach((h,i)=>tr.appendChild(el('th',i>=2?'n':null,h)));\n  th.appendChild(tr); t.appendChild(th);\n  const tb=el('tbody');\n  rows.forEach(r=>{\n    const row=el('tr');\n    const c=el('td');\n    c.appendChild(el('strong',null,r.name));\n    c.appendChild(document.createElement('br'));\n    c.appendChild(el('span','mid', r.mid+' · '+r.detail));\n    if(r.note) c.appendChild(el('div','note', r.note));\n    row.appendChild(c);\n    row.appendChild(el('td','n', r.target==null?'—':fmt(r.target,r.unit)));\n    if(RANGE){\n      const td=el('td','n');\n      if(r.obs==null){\n        // A position, not a rate -- retention score, the open backlog. There is no\n        // honest way to recompute it for an arbitrary window, so it says so.\n        const sp=el('span','cell','—');\n        sp.title='This is a current position, not a weekly rate — it does not rescope.';\n        td.appendChild(sp);\n      } else {\n        const v=foldObs(r.obs, r.mode, RANGE[0], RANGE[1]);\n        td.appendChild(el('span','cell '+cls(v,r.target,r.unit,r.invert), fmt(v,r.unit)));\n      }\n      row.appendChild(td);\n    } else {\n      r.weekly.forEach((v,i)=>{\n        const td=el('td','n');\n        const sp=el('span','cell '+cls(v,r.target,r.unit,r.invert), fmt(v,r.unit));\n        if(i===WEEK) sp.style.outline='2px solid var(--accent)';\n        if((D.closedWeeks||[]).indexOf(i)>=0){\n          sp.textContent='—'; sp.className='cell';\n          sp.title='Office closed all week'+(((D.closedWhy||{})[i])?' — '+D.closedWhy[i]:'')+'. No working hours, so nothing to measure.';\n        }\n        td.appendChild(sp); row.appendChild(td);\n      });\n    }\n    tb.appendChild(row);\n  });\n  t.appendChild(tb);\n  const s=el('div','scroll'); s.appendChild(t); mount.appendChild(s);\n}\n\nfunction queueBlock(mount, q, key){\n  const all = q.rows;\n  const card = el('div','card');\n  card.appendChild(el('h3', null, q.title));\n  card.appendChild(el('p','lede', q.why));\n  const bar = el('div'); bar.style.cssText='display:flex;gap:9px;align-items:center;margin-bottom:10px';\n  const cnt = el('span','mid'); bar.appendChild(cnt);\n  card.appendChild(bar);\n  const host = el('div','tall'); card.appendChild(host);\n  function draw(){\n    // The one global window decides this list too -- no second picker to disagree with it.\n    const rows = all.filter(inRange);\n    cnt.textContent = rows.length+' of '+all.length+' row'+(all.length===1?'':'s')\n                    + (RANGE ? ' in this window' : '');\n    host.innerHTML='';\n    if(!rows.length){ host.appendChild(el('div','empty',\n      RANGE ? 'Nothing in this date window.' : 'Nothing here — clean sheet.')); return; }\n    const t=el('table'), th=el('thead'), tr=el('tr');\n    q.cols.forEach(c=>tr.appendChild(el('th',null,c)));\n    th.appendChild(tr); t.appendChild(th);\n    const tb=el('tbody');\n    rows.slice(0,400).forEach(r=>{\n      const row=el('tr');\n      r.forEach(cell=>{\n        const td=el('td');\n        if(typeof cell==='string' && cell.startsWith('http')){\n          const a=el('a','open','NetSuite →'); a.href=cell; a.target='_blank'; a.rel='noopener';\n          td.appendChild(a);\n        } else td.textContent = cell==null?'':cell;\n        row.appendChild(td);\n      });\n      tb.appendChild(row);\n    });\n    t.appendChild(tb); host.appendChild(t);\n  }\n  draw();\n  mount.appendChild(card);\n  return ()=>draw();\n}\n\n/* ---- period filter ------------------------------------------------------\n   Every row ships its own observations as [date, numerator, denominator], with\n   the business-hours arithmetic already applied upstream. So rescoping a number\n   is a date comparison and a sum -- the clock, the holiday calendar and the\n   closure rules are never re-implemented here and cannot drift from the build.\n   This fold was cross-checked against all 198 precomputed weekly figures. */\nvar RANGE = null;          // [start, end] inclusive, or null for \"All\"\n\n/* One date rule for the whole page. Every list is filtered by scanning its row for\n   a YYYY-MM-DD and comparing; every scorecard row is folded over the same window.\n   Sara, 9 Oct: one filter on every tab, not three that disagree. */\nvar DATE_RE = /(\\d{4}-\\d{2}-\\d{2})/;\nfunction rowDate(r){\n  for(var i=0;i<r.length;i++){\n    var c=r[i];\n    if(typeof c==='string'){\n      var m=c.match(DATE_RE);\n      if(m && c.indexOf('netsuite.com')<0) return m[1];   // links carry digits too\n    }\n  }\n  return null;\n}\nfunction inRange(r){\n  if(!RANGE) return true;\n  var d=rowDate(r);\n  if(!d) return false;                 // undated row cannot be placed in a window\n  return d>=RANGE[0] && d<=RANGE[1];\n}\n\nfunction rnd(x){const f=Math.floor(x);return (x-f===0.5)?(f%2===0?f:f+1):Math.round(x);}\nfunction foldObs(o, mode, a, b){\n  let n=0, den=0;\n  for(let i=0;i<o.length;i++){\n    const d=o[i][0];\n    if(!d) continue;\n    if(a && d<a) continue;\n    if(b && d>b) continue;\n    n += o[i][1]; den += o[i][2];\n  }\n  if(mode==='pct') return den ? rnd(n/den*100) : null;\n  return mode==='sum' ? rnd(n) : n;\n}\n\n/* ---- the one date filter ------------------------------------------------\n   Sara, 9 Oct: the same presets on every tab, defaulting to last week.\n   \"Last week\" means the most recent COMPLETED week that had working hours. The\n   plain last calendar week can be a full closure -- 28 Sep-4 Oct 2026 was Succos --\n   and defaulting to it opens the file on a board of dashes that reads as broken.\n   Skipping it is one line; the label always names the window it landed on, and\n   says so when a closed week was stepped over. Set SKIP_CLOSED=false for strict\n   last-calendar-week. */\nvar SKIP_CLOSED = true;\n\nfunction lastScoredWeek(){   /* also sets which column the All view outlines */\n  const wr = D.weekRanges || [], cw = D.closedWeeks || [];\n  for(let i=wr.length-1; i>=0; i--){\n    if(SKIP_CLOSED && cw.indexOf(i)>=0) continue;\n    return i;\n  }\n  return -1;\n}\n\nfunction iso(d){ return d.toISOString().slice(0,10); }\n\nfunction applyRange(kind){\n  const f=$('#pf'), t=$('#pt'), custom = kind==='c';\n  f.classList.toggle('hid', !custom); t.classList.toggle('hid', !custom);\n  let lab='';\n  if(kind==='all'){\n    RANGE=null;\n    lab='All four weeks · '+D.span[0]+' to '+D.span[1]+' · trend by week';\n  } else if(kind==='lw'){\n    const i=lastScoredWeek();\n    if(i<0){ RANGE=null; lab='No week with working hours in range.'; }\n    else {\n      RANGE=D.weekRanges[i].slice();\n      lab='Last week · '+RANGE[0]+' to '+RANGE[1];\n      const skipped=(D.weekRanges.length-1)-i;\n      if(skipped>0) lab+=' — the '+(skipped===1?'week':skipped+' weeks')+\n        ' after it had no working hours (office closed), so nothing to show there';\n    }\n  } else if(custom){\n    RANGE = f.value ? [f.value, t.value || D.asOf] : null;\n    lab = RANGE ? ('Showing '+RANGE[0]+' to '+RANGE[1]) : 'Pick a start date';\n  } else {\n    const n=+kind, st=new Date(D.asOf); st.setDate(st.getDate()-n);\n    RANGE=[iso(st), D.asOf];\n    lab='Last '+n+' days · '+RANGE[0]+' to '+RANGE[1];\n  }\n  $('#perlab').textContent=lab;\n  renderAll();\n}\n\nfunction rangeSetup(){\n  document.querySelectorAll('#rpre button').forEach(function(b){\n    b.onclick=function(){\n      document.querySelectorAll('#rpre button').forEach(function(x){\n        x.setAttribute('aria-pressed', x===b)});\n      applyRange(b.dataset.r);\n    };\n  });\n  [$('#pf'),$('#pt')].forEach(function(e){ e.onchange=function(){ applyRange('c'); }; });\n  const li = lastScoredWeek();\n  if(li >= 0) WEEK = li;                  // highlight the same week the default lands on\n  applyRange('lw');                       // the default, every time the file opens\n}\n\nconst redraws = [];\nfunction buildPane(id, rows, queues, heading, lede){\n  const m = $(id); m.innerHTML='';\n  if(lede) m.appendChild(el('p','lede', lede));\n  if(rows && rows.length) enterBox(m, rows, heading);\n  if(rows && rows.length){ m.appendChild(el('h2',null,'Four-week trend')); rowTable(m, rows); }\n  if(queues){\n    m.appendChild(el('h2',null,'What to look at'));\n    Object.keys(queues).forEach(k=>{ redraws.push(queueBlock(m, queues[k], k)); });\n  }\n}\n\n/* ---- Dig into the data -------------------------------------------------\n   Same shape as the team dashboard: one picker, a search box, a date window\n   with presets, and the records underneath. Sectioned into what is yours and\n   what belongs to nobody, because the second group is the one that rots. */\nvar DIG = null;\nfunction digSetup(){\n  const mine = D.queues || {}, un = D.unowned || {};\n  if(!Object.keys(mine).length && !Object.keys(un).length) return;\n  DIG = Object.assign({}, mine, un);\n  const sel = $('#dsel');\n  function group(label, obj){\n    const keys = Object.keys(obj);\n    if(!keys.length) return;\n    const g = el('optgroup'); g.label = label;\n    keys.forEach(function(k){\n      const o = el('option'); o.value = k;\n      o.dataset.base = obj[k].title;      // count is filled in by digCounts()\n      g.appendChild(o);\n    });\n    sel.appendChild(g);\n  }\n  group('Yours to work', mine);\n  group('Nobody owns these', un);\n  sel.onchange = digDraw;\n  $('#dfind').oninput = digDraw;\n  digDraw();\n}\n\n/* The count beside each list is what the CURRENT window holds, not the all-time total.\n   It read as a fixed number before and contradicted the table underneath it. */\nfunction digCounts(){\n  const sel = $('#dsel');\n  if(!sel) return;\n  Array.prototype.forEach.call(sel.options, function(o){\n    const q = DIG[o.value];\n    if(!q || !o.dataset.base) return;\n    o.textContent = o.dataset.base + ' (' + q.rows.filter(inRange).length + ')';\n  });\n}\n\nfunction digDraw(){\n  const k = $('#dsel').value, q = DIG[k];\n  if(!q) return;\n  $('#dtitle').textContent = q.title;\n  $('#dwhy').textContent = q.why;\n  const term = $('#dfind').value.toLowerCase();\n  const rows = q.rows.filter(function(r){\n    if(term && !r.join(' ').toLowerCase().includes(term)) return false;\n    return inRange(r);\n  });\n  $('#dcount').textContent = rows.length + ' of ' + q.rows.length + ' records';\n  digCounts();\n  const host = $('#dtable'); host.innerHTML='';\n  const t = el('table'), th = el('thead'), tr = el('tr');\n  q.cols.forEach(function(c){ tr.appendChild(el('th',null,c)); });\n  th.appendChild(tr); t.appendChild(th);\n  const tb = el('tbody');\n  if(!rows.length){\n    const r0 = el('tr'), td = el('td',null,\n      RANGE ? 'Nothing in this date window.' : 'Nothing here — this queue is clear.');\n    td.colSpan = q.cols.length; r0.appendChild(td); tb.appendChild(r0);\n  }\n  rows.slice(0,800).forEach(function(r){\n    const row = el('tr');\n    r.forEach(function(cell,i){\n      const td = el('td');\n      if(typeof cell==='string' && cell.indexOf('http')===0){\n        const a2 = el('a',null,'open'); a2.href=cell; a2.target='_blank';\n        a2.rel='noopener'; td.appendChild(a2);\n      } else td.textContent = cell==null ? '' : cell;\n      row.appendChild(td);\n    });\n    tb.appendChild(row);\n  });\n  t.appendChild(tb); host.appendChild(t);\n}\n\nfunction renderAll(){\n  redraws.length=0;\n  buildPane('#p-me', D.individual, null,\n    'Enter these in Success.co',\n    'Your own measurables. Nobody else’s numbers appear in this file.');\n  if(D.pod && D.pod.length){\n    buildPane('#p-pod', D.pod, null, 'Enter these pod numbers in Success.co',\n      'These count the whole pod’s activity and are scored under your name.');\n  }\n  Object.keys(D.members||{}).forEach(m=>{\n    buildPane('#p-'+m, D.members[m].rows, D.members[m].queues, 'Their numbers this week',\n      D.members[m].name + ' — for you as pod lead. They have their own copy of this.');\n  });\n  if(DIG) digDraw();                      // the dig tab is on the same window as everything else\n}\n\ndocument.addEventListener('DOMContentLoaded',()=>{\n  digSetup();\n  rangeSetup();                           // calls renderAll() with the default window\n  document.querySelectorAll('.tabs button').forEach(b=>b.onclick=()=>{\n    document.querySelectorAll('.tabs button').forEach(x=>x.setAttribute('aria-selected',x===b));\n    document.querySelectorAll('.pane').forEach(p=>p.classList.toggle('on',p.id==='p-'+b.dataset.t));\n  });\n  // Every row list on the page that can carry retention rows: mine, the pod's, each member's.\n  const lists = () => [D.individual, D.pod || []].concat(Object.keys(D.members || {}).map(m => D.members[m].rows));\n  const hasRet = () => lists().some(l => l.some(r => /^#17/.test(r.mid)));\n  const failRet = () => { lists().forEach(l => l.forEach(r => { if (/^#17/.test(r.mid))\n      r.note = 'The retention figures could not be loaded just now — reload the page to try again.'; }));\n    renderAll(); };\n  const swap = (list, fresh) => (fresh || []).forEach(nr => {\n    const i = list.findIndex(r => r.mid === nr.mid); if (i >= 0) list[i] = nr; });\n  if (!D.retUrl && hasRet()) failRet();\n  if (D.retUrl && hasRet()) {\n    fetch(D.retUrl, { credentials: 'same-origin' })\n      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })\n      .then(j => {\n        swap(D.individual, j.rows);\n        if (D.pod) swap(D.pod, j.pod);\n        Object.keys(j.members || {}).forEach(m => { if (D.members && D.members[m]) swap(D.members[m].rows, j.members[m]); });\n        renderAll();\n      })\n      .catch(failRet);\n  }\n});\n</script>\n";

    function esc(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function safeJson(o) {
        return JSON.stringify(o).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
            .replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    }

    /**
     * @param {Object} pay      person payload (engine.personPayload)
     * @param {Object} o        { stamp, notices:[string], adminBar: html|null }
     */
    function render(pay, o) {
        o = o || {};
        var full = pay.meFull;
        var DIGPANE = '<section class="pane" id="p-dig">'
            + '<p class="lede">Every number on your scorecard has the records behind it here. '
            + 'Pick a list or search it; the date window at the top of the page applies here too. Open any row straight in '
            + 'NetSuite. The second group belongs to nobody &mdash; those are the ones that '
            + 'sit longest, so they are on everyone&rsquo;s page.</p>'
            + '<div class="digctl">'
            + '<select id="dsel"></select>'
            + '<input type="search" id="dfind" placeholder="Search &mdash; customer, subject, '
            + 'reference&hellip;">'
            + '</div>'
            + '<div class="digctl">'
            + '<span class="dcount" id="dcount"></span>'
            + '</div>'
            + '<h2 id="dtitle"></h2><p class="why" id="dwhy"></p>'
            + '<div id="dtable"></div></section>';

        var tabs = [['me', 'My scorecard']];
        var panes = ['<section class="pane on" id="p-me"></section>'];
        var isLead = pay.pod && pay.pod.length;
        if (isLead) {
            tabs.push(['pod', 'My pod']);
            panes.push('<section class="pane" id="p-pod"></section>');
            Object.keys(pay.members || {}).forEach(function (m) {
                tabs.push([m, esc(pay.members[m].name.split(' ')[0])]);
                panes.push('<section class="pane" id="p-' + m + '"></section>');
            });
        }
        tabs.push(['dig', 'Dig into the data']);
        panes.push(DIGPANE);
        var tabhtml = tabs.map(function (t, i) {
            return '<button data-t="' + t[0] + '" role="tab" aria-selected="' + (i === 0 ? 'true' : 'false') + '">' + t[1] + '</button>';
        }).join('');
        var scope = o.scope || (isLead
            ? 'This file covers you and the ' + esc(pay.podName) + ' pod you lead. Each member also has their own copy.'
            : 'This file covers you only. No other rep’s numbers, names or records appear anywhere in it.');

        var notices = (o.notices || []).map(function (n) { return '<div class="gap">' + esc(n) + '</div>'; }).join('');

        return HEAD.replace('__TITLE__', esc(full))
            + '<h1>Weekly scorecard &middot; ' + esc(full) + '</h1>'
            + '<p class="sub">' + scope + '</p>'
            + '<p class="stamp">Royal Bag &middot; ' + esc(o.stamp || '') + ' &middot; live NetSuite</p>'
            + (o.adminBar || '') + notices
            + '<div class="controls"><label class="lab">Dates</label>'
            + '<span id="rpre" class="pre">'
            + '<button data-r="lw" aria-pressed="true">Last week</button>'
            + '<button data-r="14">14d</button><button data-r="30">30d</button>'
            + '<button data-r="90">90d</button><button data-r="all">All</button>'
            + '<button data-r="c">Custom</button></span>'
            + '<input type="date" id="pf" class="hid"><input type="date" id="pt" class="hid">'
            + '<span class="mid" id="perlab"></span></div>'
            + '<p class="stamp">This window applies to every tab &mdash; the measurables, '
            + 'the lists underneath them and Dig into the data. Business hours only '
            + '(Mon&ndash;Thu 9&ndash;5, Fri 9&ndash;1 ET), holidays and closures excluded.</p>'
            + '<div class="tabs" role="tablist">' + tabhtml + '</div>'
            + panes.join('')
            + '<div class="credit">Every figure is computed from NetSuite records, not typed in. '
            + 'Open any row in the lists to see the record behind it. '
            + 'Where something cannot be measured honestly it shows a dash and says why &mdash; '
            + 'a blank is never a zero.</div>'
            + '</div>' + JS.replace('__PAYLOAD__', function () { return safeJson(pay); })
            + '</body></html>';
    }

    /** A plain page for "no scorecard for you" and errors, in the same design. */
    function message(title, body) {
        return HEAD.replace('__TITLE__', esc(title)) + '<h1>' + esc(title) + '</h1><div class="gap">'
            + esc(body) + '</div></div></body></html>';
    }

    return { render: render, message: message };
})();

    }

    // ===================================================================== 5. SUITELET


    var EASTERN = 'America/New_York';

    // ------------------------------------------------------------ SuiteQL
    // PAGINATION IS NOT OPTIONAL. message, transaction, customer and supportcase
    // all run to thousands of rows; one un-paged call returns a page and looks complete.
    function runAll(sql) {
        var out = [];
        var paged = query.runSuiteQLPaged({ query: sql, pageSize: 1000 });
        paged.pageRanges.forEach(function (r) {
            paged.fetch({ index: r.index }).data.asMappedResults().forEach(function (row) { out.push(row); });
        });
        if (paged.count != null && paged.count !== out.length)
            throw new Error('Pagination mismatch: expected ' + paged.count + ' rows, collected ' + out.length);
        return out;
    }
    function inBatches(ids, size, fn) {
        var out = [];
        for (var i = 0; i < ids.length; i += size) out = out.concat(fn(ids.slice(i, i + size)));
        return out;
    }
    function d(isoStr) { return "TO_DATE('" + isoStr + "','YYYY-MM-DD')"; }
    function addDays(isoStr, n) { return E.iso(E.P(isoStr) + n * E.DAY); }

    /** Every query, from pull.py, with the windows derived from today. */
    function pull(weeks, today) {
        var W = {
            msg_from: addDays(weeks[0][0], -14), msg_to: addDays(today, 2),    // tail PAST today: late replies
            case_from: addDays(weeks[0][0], -14), case_to: addDays(today, 1),
            call_from: addDays(weeks[0][0], -14), call_to: addDays(today, 1),
            lead_from: addDays(today, -96),                                     // the 90-day period filter has range
            order_from: weeks[0][0], to: addDays(today, 1)
        };
        var t0 = Date.now(), data = {};

        // ~1,600 rows/week. NEVER aggregate on this table with a filter on author.
        data.messages = runAll(
            "SELECT id, author, entity, activity, transaction, incoming, subject, " +
            "TO_CHAR(messagedate,'YYYY-MM-DD HH24:MI:SS') AS msgdate FROM message " +
            "WHERE messagedate >= " + d(W.msg_from) + " AND messagedate < " + d(W.msg_to) +
            // linked to no customer, ticket or transaction: no rule can ever use it
            " AND NOT (entity IS NULL AND activity IS NULL AND transaction IS NULL) ORDER BY id");

        // supportfirstreply is populated on ~27% of cases, so first reply comes from messages.
        data.cases = runAll(
            "SELECT id, casenumber, title, company, assigned, status, category, " +
            "TO_CHAR(datecreated,'YYYY-MM-DD HH24:MI:SS') AS created, " +
            "TO_CHAR(enddate,'YYYY-MM-DD HH24:MI:SS') AS closed FROM supportcase " +
            "WHERE datecreated >= " + d(W.case_from) + " AND datecreated < " + d(W.case_to) + " ORDER BY id");

        // The live open backlog — status NOT IN (5,10) = not Closed, not Spam. Aggregates on
        // message are safe here because the filter is activity = <id>, not author.
        data.openCases = runAll(
            "SELECT c.id, c.casenumber, c.company, c.assigned, c.status, c.category, c.title, " +
            "TO_CHAR(c.datecreated,'YYYY-MM-DD HH24:MI:SS') AS created, " +
            "TO_CHAR(c.lastmodifieddate,'YYYY-MM-DD HH24:MI:SS') AS touched, " +
            "NVL(x.out_n, 0) AS out_n, NVL(x.in_n, 0) AS in_n, x.last_out_utc, x.last_in_utc " +
            "FROM supportcase c LEFT JOIN (" +
            "  SELECT m.activity AS a, SUM(CASE WHEN m.incoming='F' THEN 1 ELSE 0 END) AS out_n, " +
            "  SUM(CASE WHEN m.incoming='T' THEN 1 ELSE 0 END) AS in_n, " +
            "  TO_CHAR(MAX(CASE WHEN m.incoming='F' THEN m.messagedate END),'YYYY-MM-DD HH24:MI:SS') AS last_out_utc, " +
            "  TO_CHAR(MAX(CASE WHEN m.incoming='T' THEN m.messagedate END),'YYYY-MM-DD HH24:MI:SS') AS last_in_utc " +
            "  FROM message m WHERE m.activity IN (SELECT id FROM supportcase WHERE status NOT IN (5, 10) " +
            "    AND datecreated >= TO_DATE('2026-01-01','YYYY-MM-DD')) GROUP BY m.activity) x ON x.a = c.id " +
            "WHERE c.status NOT IN (5, 10) AND c.datecreated >= TO_DATE('2026-01-01','YYYY-MM-DD') ORDER BY c.id");

        // Use the _num sentiment field. The text list has a different id order and
        // reading it silently swaps Neutral and Negative.
        data.calls = runAll(
            "SELECT id, owner, assigned, company, title, " +
            "TO_CHAR(createddate,'YYYY-MM-DD HH24:MI:SS') AS created, " +
            "custevent_rb_issue_category AS issue_cat, custevent_rb_action_required AS action, " +
            "custevent_rb_aiprocessed AS aiproc, custevent_rb_customer_sentiment_end_num AS sent_end " +
            "FROM phonecall WHERE createddate >= " + d(W.call_from) + " AND createddate < " + d(W.call_to) +
            " ORDER BY id");

        // Every new customer/prospect record IS a lead. entitystatus 22 = Spam.
        data.customers = runAll(
            "SELECT id, salesrep, entitystatus, custentity_atlas_high_impact AS hvtflag, " +
            "TO_CHAR(firstorderdate,'YYYY-MM-DD') AS firstorder, TO_CHAR(datecreated,'YYYY-MM-DD HH24:MI:SS') AS created " +
            "FROM customer WHERE datecreated >= " + d(W.lead_from) + " AND datecreated < " + d(W.to) +
            " ORDER BY id");

        data.quotes = runAll(
            "SELECT id, tranid, entity, employee, status, foreigntotal, " +
            "TO_CHAR(createddate,'YYYY-MM-DD HH24:MI:SS') AS created FROM transaction " +
            "WHERE recordtype = 'estimate' AND createddate >= " + d(W.lead_from) +
            " AND createddate < " + d(W.to) + " ORDER BY id");

        // Opportunities only so they can be EXCLUDED from lead contact.
        data.opps = runAll(
            "SELECT id, tranid, entity, employee, TO_CHAR(createddate,'YYYY-MM-DD HH24:MI:SS') AS created " +
            "FROM transaction WHERE recordtype = 'opportunity' AND createddate >= " + d(W.lead_from) +
            " AND createddate < " + d(W.to) + " ORDER BY id");

        // THIS FILTER IS NOT A GUESS: it reproduces customsearch4450/4451 to the cent.
        data.orders = runAll(
            "SELECT id, tranid, entity, employee, status, foreigntotal, " +
            "TO_CHAR(trandate,'YYYY-MM-DD') AS trandate, " +
            "TO_CHAR(createddate,'YYYY-MM-DD HH24:MI:SS') AS created FROM transaction " +
            "WHERE recordtype = 'salesorder' AND trandate >= " + d(W.order_from) +
            " AND trandate < " + d(W.to) + " AND employee IS NOT NULL AND status <> 'A' " +
            "AND (custbody_rb_blanket_so IS NULL OR custbody_rb_blanket_so <> 'T') ORDER BY id");

        data._ms = Date.now() - t0;
        data._window = W;
        return data;
    }

    /** verify_pull(): the checks that have actually gone wrong in real builds. */
    function verifyPull(data, today) {
        var problems = [];
        var latest = '';
        data.messages.forEach(function (m) { if (m.msgdate > latest) latest = m.msgdate; });
        // THE ONE THAT BIT TWICE: a truncated tail makes recent inbound look unanswered.
        if (latest.slice(0, 10) < addDays(today, -1))
            problems.push('The newest email in the data is ' + (latest || 'missing') + '. Recent inbound may read as unanswered.');
        var seen = {};
        data.messages.forEach(function (m) { if (seen[m.id]) problems.push('Duplicate message ids — pages were merged wrong.'); seen[m.id] = 1; });
        if (data.orders.some(function (o) { return o.status === 'A'; })) problems.push('A Pending Approval order survived the sales filter.');
        return problems.filter(function (p, i, a) { return a.indexOf(p) === i; });
    }

    // ------------------------------------------------------------ lookups
    function names(ids) {
        var out = {};
        inBatches(ids, 900, function (b) {
            return runAll('SELECT id, entityid, companyname, isperson FROM customer WHERE id IN (' + b.join(',') + ')');
        }).forEach(function (r) {
            var n = r.companyname || r.entityid;
            // A name that is itself an email address is not shown — these pages get passed around.
            if (n && /@/.test(n)) n = '(record ' + r.id + ')';
            if (n) out[Number(r.id)] = n;
        });
        Object.keys(E.NAME_OVERRIDE).forEach(function (k) { out[k] = E.NAME_OVERRIDE[k]; });
        return out;
    }
    function caseNos(ids, known) {
        var need = ids.filter(function (i) { return !known[i]; });
        inBatches(need, 900, function (b) {
            return runAll('SELECT id, casenumber FROM supportcase WHERE id IN (' + b.join(',') + ')');
        }).forEach(function (r) { known[Number(r.id)] = r.casenumber; });
        return known;
    }
    function tranInfo(ids) {
        var out = {};
        inBatches(ids, 900, function (b) {
            return runAll('SELECT id, tranid, recordtype FROM transaction WHERE id IN (' + b.join(',') + ')');
        }).forEach(function (r) { out[Number(r.id)] = { tranid: r.tranid, type: r.recordtype }; });
        return out;
    }

    /**
     * The retention system's NetSuite pull (retention-pod skill, STEP 2), for the pod the
     * rep belongs to, shaped into ns_raw_data.json and run through the ported engine.
     */
    /** Retention for this rep's pod, computed once per pod and reused for 4 hours. */
    function retentionCached(who, today, refresh) {
        var empId = null;
        Object.keys(E.EMPLOYEE_TO_REP).forEach(function (k) { if (E.EMPLOYEE_TO_REP[k] === who) empId = Number(k); });
        var pod = RET_PODS.filter(function (p) { return p.ids.indexOf(empId) >= 0; })[0];
        if (!pod) return null;
        var c = null, key = 'ret:v1:' + pod.name.replace(/\W+/g, '_') + ':' + today;
        try { c = cache.getCache({ name: 'rb_scorecard_retention', scope: cache.Scope.PROTECTED }); } catch (e) { c = null; }
        if (c && !refresh) {
            try { var hit = c.get({ key: key }); if (hit) return JSON.parse(hit); } catch (e) { /* recompute */ }
        }
        var t0 = Date.now(), r = retentionFor(who, today);
        log.audit('retention timing', { pod: pod.name, ms: Date.now() - t0 });
        if (c && r) { try { c.put({ key: key, value: JSON.stringify(r), ttl: 4 * 3600 }); } catch (e) { /* too big or unavailable */ } }
        return r;
    }

    function retentionFor(who, today) {
        var empId = null;
        Object.keys(E.EMPLOYEE_TO_REP).forEach(function (k) { if (E.EMPLOYEE_TO_REP[k] === who) empId = Number(k); });
        var pod = RET_PODS.filter(function (p) { return p.ids.indexOf(empId) >= 0; })[0];
        if (!pod) return null;
        var IDS = pod.ids.join(','), full = {};
        pod.ids.forEach(function (i) { full[i] = E.FULL[E.EMPLOYEE_TO_REP[i]]; });
        var NAME = "NVL(c.companyname, c.entityid)";
        function trans(type, from, to) {
            return runAll("SELECT " + NAME + " AS customer, c.salesrep AS ownerid, TO_CHAR(t.trandate,'YYYY-MM') AS ym, "
                + "SUM(t.foreigntotal) AS amt, COUNT(*) AS cnt, MAX(TO_CHAR(t.trandate,'MM/DD/YYYY')) AS maxd "
                + "FROM transaction t JOIN customer c ON c.id = t.entity WHERE t.recordtype = '" + type + "' "
                + "AND c.salesrep IN (" + IDS + ") AND t.trandate >= TO_DATE('" + from + "','YYYY-MM-DD') "
                + (to ? "AND t.trandate < TO_DATE('" + to + "','YYYY-MM-DD') " : "")
                + "GROUP BY " + NAME + ", c.salesrep, TO_CHAR(t.trandate,'YYYY-MM') ORDER BY 1, 3");
        }
        // Record types are salesorder and invoice — salesord/custinvc return zero rows silently.
        var T = {}, T0 = Date.now();
        var orders = trans('salesorder', '2025-01-01', null);
        T.orders = Date.now() - T0; T0 = Date.now();
        var invoices = trans('invoice', '2023-01-01', '2025-01-01');
        T.invoices = Date.now() - T0; T0 = Date.now();
        var activity = runAll("SELECT " + NAME + " AS customer, TO_CHAR(MAX(ta.duedate),'YYYY-MM-DD') AS d "
            + "FROM task ta JOIN customer c ON c.id = ta.company WHERE c.salesrep IN (" + IDS + ") "
            + "AND ta.duedate >= TO_DATE('2024-01-01','YYYY-MM-DD') AND ta.duedate <= CURRENT_DATE "
            + "GROUP BY c.id, " + NAME + " ORDER BY c.id");
        T.activity = Date.now() - T0; T0 = Date.now();
        // Genuine correspondence only: no machine mail, no order confirmations or quote
        // documents, no auto-replies, and no AR — AR is finance, not the rep being in touch.
        // Only each customer's LATEST genuine contact matters, so the expensive check of the
        // email body is made only on their 5 most recent emails. Customers whose 5 most
        // recent are all machine-generated get the full scan, so the result stays exact
        // (verified customer by customer against the full scan: 129 identical, 0 different).
        var S = "UPPER(NVL(m.subject,' '))";
        var CHEAP = "c.salesrep IN (" + IDS + ") AND m.messagedate >= TO_DATE('2025-01-01','YYYY-MM-DD') "
            + "AND NOT (m.incoming = 'F' AND m.transaction IS NOT NULL AND m.hasattachment = 'T' "
            + "  AND " + S + " NOT LIKE 'RE:%' AND " + S + " NOT LIKE 'FW%') "
            + ['AUTOMATIC REPLY%', 'OUT OF OFFICE%', 'UNDELIVERABLE%', '%STATEMENT%', '%OPEN INVOICE%', '%PAST DUE%',
               '%OVERDUE%', '%REMITTANCE%', '%COLLECTION%', '%PAYMENT #%', '%PAYMENT APPLIED%', '%YOUR PAYMENT%',
               '%PREPAYMENT REQUIRED%'].map(function (p) { return "AND " + S + " NOT LIKE '" + p + "' "; }).join('')
            + "AND NVL(LOWER(m.authoremail),' ') <> 'suri@royalbag.com' ";
        var BODY_OK = "NVL(m2.message,' ') NOT LIKE '<?xml%' AND NVL(m2.message,' ') NOT LIKE '%<!DOCTYPE pdf%'";
        var TOP = 5;
        var ranked = runAll("SELECT r.cid, MAX(" + NAME + ") AS customer, "
            + "TO_CHAR(MAX(CASE WHEN " + BODY_OK + " THEN r.md END),'YYYY-MM-DD') AS d, "
            + "SUM(CASE WHEN " + BODY_OK + " THEN 1 ELSE 0 END) AS ok, COUNT(*) AS ranked "
            + "FROM (SELECT c.id AS cid, m.id AS mid, m.messagedate AS md, "
            + "  ROW_NUMBER() OVER (PARTITION BY c.id ORDER BY m.messagedate DESC, m.id DESC) AS rn "
            + "  FROM message m JOIN customer c ON c.id = m.entity WHERE " + CHEAP + ") r "
            + "JOIN message m2 ON m2.id = r.mid JOIN customer c ON c.id = r.cid "
            + "WHERE r.rn <= " + TOP + " GROUP BY r.cid ORDER BY r.cid");
        var contacts = [], deep = [];
        ranked.forEach(function (r) {
            if (Number(r.ok) > 0) contacts.push({ cid: Number(r.cid), customer: r.customer, d: r.d });
            else if (Number(r.ranked) >= TOP) deep.push(Number(r.cid));   // all 5 were machine mail: look further back
        });
        var t1 = Date.now();
        inBatches(deep, 900, function (b) {
            return runAll("SELECT c.id AS cid, " + NAME + " AS customer, TO_CHAR(MAX(m.messagedate),'YYYY-MM-DD') AS d "
                + "FROM message m JOIN customer c ON c.id = m.entity WHERE " + CHEAP + " AND c.id IN (" + b.join(',') + ") "
                + "AND NVL(m.message,' ') NOT LIKE '<?xml%' AND NVL(m.message,' ') NOT LIKE '%<!DOCTYPE pdf%' "
                + "GROUP BY c.id, " + NAME);
        }).forEach(function (r) { contacts.push({ cid: Number(r.cid), customer: r.customer, d: r.d }); });
        contacts.sort(function (x, y) { return x.cid - y.cid; });
        T.contacts = Date.now() - T0; T.deep_customers = deep.length; T.deep_ms = Date.now() - t1; T0 = Date.now();
        // Forward-dated tasks with genuine reorder intent — not birthdays or generic follow-ups.
        var tasks = runAll("SELECT " + NAME + " AS customer, TO_CHAR(MIN(ta.duedate),'YYYY-MM-DD') AS d "
            + "FROM task ta JOIN customer c ON c.id = ta.company WHERE c.salesrep IN (" + IDS + ") "
            + "AND ta.duedate > CURRENT_DATE AND REGEXP_LIKE(LOWER(ta.title), "
            + "'reorder|re-order|restock|re-stock|stock up|order due|time to order|due to order') "
            + "GROUP BY c.id, " + NAME + " ORDER BY c.id");

        T.tasks = Date.now() - T0;
        // STEP 3 — ns_raw_data.json: each customer-month row expands into cnt orders of amt/cnt.
        function expand(rows) {
            var out = [];
            rows.forEach(function (r) {
                var cnt = Number(r.cnt) || 1, amt = Number(r.amt) || 0, nm = RET.stripC(r.customer);
                for (var i = 0; i < cnt; i++) out.push({ date: r.maxd, customer: nm, amount: amt / cnt, owner: full[Number(r.ownerid)] || '' });
            });
            return out;
        }
        var repTasks = {};
        tasks.forEach(function (r) { repTasks[RET.stripC(r.customer)] = r.d; });
        var raw = {
            pod_members: pod.ids.map(function (i) { return full[i]; }),
            orders: expand(orders), invoices: expand(invoices),
            activity: activity.map(function (r) { return { customer: RET.stripC(r.customer), last_activity_date: r.d }; }),
            contacts: contacts.map(function (r) { return { customer: RET.stripC(r.customer), date: r.d }; }),
            rep_tasks: repTasks, exclusions: RET_EXCEPTIONS
        };
        var res = RET.compute(raw, today);
        var reps = {};
        pod.ids.forEach(function (i) { reps[full[i]] = RET.view(res.customers, full[i]); });
        var podView = RET.view(res.customers, null);
        log.audit('retention computed', { pod: pod.name, ms_by_query: T, customers: res.customers.length, rejectedSnoozes: res.rejected.length,
            rows: { orders: orders.length, invoices: invoices.length, activity: activity.length, contacts: contacts.length, tasks: tasks.length } });
        return { asOf: today, reps: reps, pod: podView, THIN_BOOK_MIN: RET.THIN_BOOK_MIN };
    }


    // ------------------------------------------------------------ links
    function linker(base) {
        var NS = base + '/app/';
        var TYPE_PATH = { estimate: 'accounting/transactions/estimate.nl?id=',
            salesorder: 'accounting/transactions/salesord.nl?id=',
            opportunity: 'accounting/transactions/opprtnty.nl?id=',
            invoice: 'accounting/transactions/custinvc.nl?id=' };
        var L = { 'case': 'crm/support/supportcase.nl?id=', quote: 'accounting/transactions/estimate.nl?id=',
            order: 'accounting/transactions/salesord.nl?id=', cust: 'common/entity/custjob.nl?id=',
            call: 'crm/calendar/call.nl?id=', any: 'accounting/transactions/transaction.nl?id=' };
        return function (kind, id) {
            if (kind.indexOf('type:') === 0) return NS + (TYPE_PATH[kind.slice(5)] || L.any) + id;
            return NS + L[kind] + id;
        };
    }

    // ------------------------------------------------------------ time
    /** Today and now on the office clock (US Eastern, real DST), whatever zone the server runs in. */
    function etParts(date) {
        var et = E.utcToEt(date.getTime());
        var dt = E.fmtMin(et) + ':' + ('0' + new Date(et).getUTCSeconds()).slice(-2);
        return { date: E.iso(et), dt: dt };
    }

    // ------------------------------------------------------------ build
    /** What NetSuite says "now" is in this session, minus real UTC: the viewer's offset. */
    function sessionOffsetMinutes() {
        try {
            var r = runAll("SELECT TO_CHAR(CURRENT_DATE,'YYYY-MM-DD HH24:MI:SS') AS now FROM DUAL")[0];
            if (!r || !r.now) return null;
            return Math.round(((E.P(r.now) - Date.now()) / E.MIN) / 15) * 15;
        } catch (e) { return null; }   // only used for zones outside the table
    }

    /**
     * Put every timestamp on the office clock before computing. message = UTC (handled
     * by the engine), phonecall = Eastern already, everything else = the viewer's zone.
     */
    function toOfficeClock(data, viewer) {
        var east = E.zone(EASTERN);
        function fix(s) { return s ? E.fmtSec(east.fromUtc(viewer.toUtc(E.P(s)))) : s; }
        data.cases.forEach(function (r) { r.created = fix(r.created); r.closed = fix(r.closed); });
        data.openCases.forEach(function (r) { r.created = fix(r.created); r.touched = fix(r.touched); });
        data.customers.forEach(function (r) { r.created = fix(r.created); });
        data.quotes.forEach(function (r) { r.created = fix(r.created); });
        data.opps.forEach(function (r) { r.created = fix(r.created); });
        data.orders.forEach(function (r) { r.created = fix(r.created); });
    }

    /** Every date-time shown in a list, from the office clock to the viewer's own. */
    function toViewerClock(pay, viewer) {
        var east = E.zone(EASTERN), DT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
        function conv(q) {
            Object.keys(q).forEach(function (k) {
                q[k].rows = q[k].rows.map(function (row) {
                    return row.map(function (c) {
                        return (typeof c === 'string' && DT.test(c)) ? E.fmtMin(viewer.fromUtc(east.toUtc(E.P(c)))) : c;
                    });
                });
            });
        }
        conv(pay.queues); conv(pay.unowned);
        Object.keys(pay.members || {}).forEach(function (m) { conv(pay.members[m].queues); });
    }

    /**
     * Pull and compute ONCE, then build every rep's page from the same data. The pull is
     * identical for every rep (all customer email, tickets, calls); only the slicing
     * differs. So the first visitor pays for the pull and every rep's page is cached from it.
     */
    function buildAll(ctx) {
        var now = etParts(new Date());
        var today = now.date;
        var weeks = E.weeksEnding(today);
        var data = pull(weeks, today);
        var problems = verifyPull(data, today);
        var viewer = ctx.viewer;
        if (!viewer.isEastern) toOfficeClock(data, viewer.zone);

        var C = E.compute(data, { today: today, weeks: weeks, dataCutoff: now.dt, now: now.dt, quoteAgeFrom: today });

        // Names, case numbers and transaction numbers — for what any rep's page shows, in one go.
        var ids = { cust: {}, 'case': {}, tran: {} };
        E.EVERYONE.forEach(function (n) {
            var r = E.referencedIds(n, C);
            ['cust', 'case', 'tran'].forEach(function (k) { r[k].forEach(function (i) { ids[k][i] = 1; }); });
        });
        function keys(o) { return Object.keys(o).map(Number); }
        var NM = names(keys(ids.cust));
        var CN = {};
        data.cases.forEach(function (c) { CN[Number(c.id)] = c.casenumber; });
        caseNos(keys(ids['case']), CN);
        var TI = tranInfo(keys(ids.tran));
        var link = linker(ctx.base);
        var R = {
            cname: function (i) { return i == null ? '—' : (NM[i] || 'record ' + i); },
            caseNo: function (i) { return CN[i] || null; },
            tranInfo: function (i) { return TI[i] || null; },
            link: link
        };
        // Retention is slow (a whole pod's two-year history) and is a once-a-day position,
        // so it is NOT computed here: the page shows "calculating" and fetches it separately.
        var retention = 'pending';
        var notices = problems.slice();
        if (today > E.CAL_LAST) notices.push('The company calendar ends ' + E.CAL_LAST + ' — closures after that are not known, so business hours may be overstated. Regenerate the calendar.');

        log.audit('scorecard built', { pull_ms: data._ms, messages: data.messages.length,
            cases: data.cases.length, open: data.openCases.length, calls: data.calls.length, problems: problems.length });
        if (!viewer.isEastern) notices.push('Times are shown in your time zone (' + viewer.zone.label + '). Business hours are '
            + 'always measured on the office clock: Mon–Thu 9–5, Fri 9–1 Eastern.');
        if (!viewer.zone.known) notices.push('Your time zone (' + viewer.tz + ') is not in this page’s daylight-saving table, '
            + 'so its current offset is used for every date; times near a clock change may be an hour off.');
        var localNow = E.fmtMin(viewer.zone.fromUtc(Date.now()));
        var all = {};
        E.EVERYONE.forEach(function (n) {
            var pay = E.personPayload(n, C, R, retention, today);
            if (!viewer.isEastern) toViewerClock(pay, viewer.zone);
            var gate = E.leakGate(n, pay);                 // every page names only its own rep
            if (!gate.ownershipOk) throw new Error('Leakage gate: a row on ' + n + '’s page belongs to someone else.');
            all[n] = { pay: pay, notices: notices.slice(), stamp: 'computed ' + localNow + ' ' + viewer.zone.label };
        });
        return all;
    }

    function param(script, name) {
        try { var v = script.getParameter({ name: name }); return v === undefined ? null : v; }
        catch (e) { return null; }                    // parameter not created on the script record
    }

    /** Everything runs inside this, so any failure shows its real message on the page
     *  and in the execution log instead of NetSuite's generic "unexpected error". */
    function onRequest(context) {
        var stage = 'start';
        try {
            log.debug('scorecard request', 'loaded; starting');
            var at = function (s) { stage = s; };
            init(at);
            return handle(context, at);
        } catch (e) {
            log.error('scorecard failed at ' + stage, (e && (e.name + ': ' + e.message + '\n' + (e.stack || ''))) || String(e));
            try {
                if (!PAGE) throw new Error('page not initialised');
                context.response.write(PAGE.message('Weekly scorecard — error',
                    'Stopped at stage "' + stage + '": ' + ((e && (e.name || '') + ' ' + (e.message || '')) || String(e))
                    + '. Nothing is shown rather than a partial page. Send this message to your NetSuite administrator.'));
            } catch (e2) {
                context.response.write('Scorecard error at ' + stage + ': ' + (e && e.message));
            }
        }
    }

    /** Rep dropdown, rendered only for MANAGER_ROLES. Each option is that rep's page URL. */
    function repPicker(script, current) {
        var esc = function (t) { return String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); };
        var opts = (current ? '' : '<option value="" selected disabled>Choose a rep…</option>')
            + E.EVERYONE.map(function (n) {
                var u = url.resolveScript({ scriptId: script.id, deploymentId: script.deploymentId, params: { rep: n } });
                return '<option value="' + esc(u) + '"' + (n === current ? ' selected' : '') + '>' + esc(E.FULL[n]) + '</option>';
            }).join('');
        return '<div class="controls" style="position:static;border-bottom:0;margin-bottom:0">'
            + '<label class="lab" for="repsel">Rep</label>'
            + '<select id="repsel" onchange="if(this.value)location.href=this.value">' + opts + '</select>'
            + '<span class="mid">Manager view — only shown to Administrator, CEO, COO and Sales Manager roles.</span></div>';
    }

    function handle(context, at) {
        var req = context.request, res = context.response;
        if (req.method !== 'GET') { res.write(PAGE.message('Scorecard', 'Use GET.')); return; }
        var user = runtime.getCurrentUser();
        var script = runtime.getCurrentScript();
        at('access');
        // A rep: their own scorecard, and nothing on the request can change that.
        // A manager role: may pick any rep from the dropdown (&rep=<first name>).
        var own = E.EMPLOYEE_TO_REP[Number(user.id)] || null;
        var isManager = MANAGER_ROLES.indexOf(Number(user.role)) >= 0;
        var who = own;
        if (isManager && req.parameters.rep) {
            var asked = String(req.parameters.rep).toLowerCase();
            E.EVERYONE.forEach(function (n) { if (n.toLowerCase() === asked) who = n; });
        }
        var picker = isManager ? repPicker(script, who) : '';
        if (!who) {
            res.write(isManager
                ? PAGE.message('Weekly scorecard', 'Choose a rep to open their scorecard.').replace('<h1>', picker + '<h1>')
                : PAGE.message('Weekly scorecard', 'There is no scorecard for your login. If you think there should be, '
                    + 'ask for your employee record to be added to the scorecard roster.'));
            return;
        }

        if (req.parameters.part === 'retention') {
            at('retention');
            var today = etParts(new Date()).date, retv = null;
            try { retv = retentionCached(who, today, req.parameters.refresh === '1'); }
            catch (e) { log.error('retention failed', (e && e.name) + ': ' + (e && e.message)); retv = null; }
            var closed = E.closedWeeks(E.weeksEnding(today)).idx;
            function blank(rs) { rs.forEach(function (r) { closed.forEach(function (w) { r.weekly[w] = null; }); }); return rs; }
            var outj = { who: who, rows: blank(E.retentionRows(who, retv)), pod: blank(E.podRetentionRows(who, retv)), members: {} };
            var pn = E.POD_OF[who];
            if (pn && E.PODS[pn].lead === who) E.PODS[pn].members.forEach(function (m) {
                if (m !== who) outj.members[m] = blank(E.retentionRows(m, retv));
            });
            res.setHeader({ name: 'Content-Type', value: 'application/json' });
            res.write(JSON.stringify(outj));
            return;
        }

        at('preferences');
        var tz = null;
        try { tz = user.getPreference({ name: 'TIMEZONE' }); } catch (e) { tz = null; }
        var mins = param(script, 'custscript_rb_sc_cache_minutes');
        mins = mins === null || mins === '' ? 30 : Number(mins);
        at('cache');
        var c = null;
        try { c = cache.getCache({ name: 'rb_scorecard', scope: cache.Scope.PROTECTED }); } catch (e) { c = null; mins = 0; }
        function keyOf(n) { return 'v3:' + n + ':' + tz; }
        var key = keyOf(who);
        var out = null;
        try {
            if (mins > 0 && req.parameters.refresh !== '1') {
                var hit = null;
                try { hit = c.get({ key: key }); } catch (e) { hit = null; }
                if (hit) out = JSON.parse(hit);
            }
            if (!out) {
                at('domain');
                var base = 'https://' + url.resolveDomain({ hostType: url.HostType.APPLICATION });
                at('time zone');
                var vz = E.zone(tz, sessionOffsetMinutes());
                var viewer = { tz: tz, zone: vz, isEastern: vz.known && vz.label === 'ET' };
                at('pull + compute');
                var tb = Date.now();
                var all = buildAll({ base: base, viewer: viewer });
                out = all[who];
                if (mins > 0) Object.keys(all).forEach(function (n) {
                    var s = JSON.stringify(all[n]);
                    try { if (s.length < 480000) c.put({ key: keyOf(n), value: s, ttl: Math.max(300, mins * 60) }); }
                    catch (e) { log.debug('cache put skipped', n + ': ' + e.message); }
                });
                log.audit('scorecard timing', { requested: who, ms: Date.now() - tb, pages_cached: mins > 0 ? Object.keys(all).length : 0 });
            }
        } catch (e) {
            log.error('scorecard failed', e);
            res.write(PAGE.message('Weekly scorecard', 'The scorecard could not be computed: ' + ((e && e.name ? e.name + ': ' : '') + (e.message || e))
                + '. Nothing is shown rather than a partial page.'));
            return;
        }
        at('render');
        try {
            out.pay.retUrl = url.resolveScript({ scriptId: script.id, deploymentId: script.deploymentId,
                params: { rep: who, part: 'retention' } });
        } catch (e) { out.pay.retUrl = null; log.error('retention url', e && e.message); }
        res.write(PAGE.render(out.pay, { stamp: out.stamp, notices: out.notices, adminBar: picker,
            scope: who === own ? (isManager ? ((out.pay.pod && out.pay.pod.length)
                    ? 'This file covers you and the ' + out.pay.podName + ' pod you lead. Use the Rep dropdown to open any other rep’s.'
                    : 'Your own scorecard. Use the Rep dropdown to open another rep’s.') : null) : 'Manager view of ' + E.FULL[who] + '’s scorecard. ' + E.FULL[who].split(' ')[0]
                + ' sees exactly this page when they open it themselves.' }));
    }

    return { onRequest: onRequest };
});