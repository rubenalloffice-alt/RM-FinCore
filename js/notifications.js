/**
 * RM FinCore Notification Center & Smart Task Manager
 * Manages the topbar Bell notification drawer, unread badge counter,
 * offline outbox 1-click sync & preview, and month-end snapshot to-do reminders.
 */
const NotificationsManager = (function () {
  const $ = function (id) { return document.getElementById(id); };

  let wired = false;
  let offlineItems = [];
  let snapshotTask = null; // { month, label, status: 'pending'|'out-of-sync', title, desc }
  let alerts = [];
  let extAlerts = {};       // alerts handed in by other screens, by source name
  let planReminders = [];   // from the server: plan items that need attention
  let debtReminders = [];   // from the server: loan reminders (kind === 'debt')
  let negativeAccounts = []; // negative accounts from server (name & active flag only)
  let plansLoadedAt = 0;
  const PLANS_TTL_MS = 60000;
  const PLANS_POLL_MS = 300000;
  let plansTimer = null;

  function currentMonthStr() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  function prevMonthStr() {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - 1);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  function formatMonthName(mStr) {
    if (!mStr || mStr.length < 7) return mStr;
    const y = Number(mStr.slice(0, 4));
    const m = Number(mStr.slice(5, 7)) - 1;
    return new Date(y, m, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }

  /** Switches to a view cleanly via the app shell's goto-view event and scrolls to target. */
  function navigateTo(viewName, scrollTargetId, highlightBox) {
    close();
    window.dispatchEvent(new CustomEvent('goto-view', { detail: viewName }));
    if (scrollTargetId) {
      setTimeout(function () {
        const el = $(scrollTargetId);
        if (el && !el.hidden) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          if (highlightBox) {
            el.classList.remove('pulse-highlight');
            void el.offsetWidth;
            el.classList.add('pulse-highlight');
          }
        }
      }, 120);
    }
  }

  /** Calculates total unread actionable items. */
  function getUnreadCount() {
    let count = 0;
    if (offlineItems.length > 0) count += offlineItems.length;
    if (snapshotTask) count += 1;
    count += alerts.length;
    count += planReminders.length;
    count += debtReminders.length;
    return count;
  }

  /** Updates the badge on the topbar Bell icon. */
  function updateBadge() {
    const badge = $('notif-badge');
    if (!badge) return;
    const total = getUnreadCount();
    if (total > 0) {
      badge.hidden = false;
      badge.textContent = total > 9 ? '9+' : String(total);
    } else {
      badge.hidden = true;
    }
  }

  function setServerReminders(res) {
    const all = Array.isArray(res && res.reminders) ? res.reminders : [];
    planReminders = all.filter(function (r) { return r && r.kind !== 'debt'; });
    debtReminders = all.filter(function (r) { return r && r.kind === 'debt'; });
    negativeAccounts = Array.isArray(res && res.negativeAccounts) ? res.negativeAccounts : [];
  }

  /**
   * Loads the plan and loan reminders (items due soon or overdue) from the server.
   * Skipped when logged out or offline; at most once a minute unless forced.
   */
  async function refreshPlans(force) {
    if (typeof Api === 'undefined' || !Api.getToken() || !navigator.onLine) return;
    if (!force && Date.now() - plansLoadedAt < PLANS_TTL_MS && (planReminders.length > 0 || debtReminders.length > 0)) return;
    plansLoadedAt = Date.now();
    try {
      const hasStore = typeof AppStore !== 'undefined';
      if (hasStore && !force) await AppStore.waitBootstrap();
      if (hasStore && force) AppStore.invalidate(['reminders']);
      const res = hasStore
        ? await AppStore.getReminders({
            force: !!force,
            onUpdate: function (fresh) {
              setServerReminders(fresh);
              checkSmartAlerts();
              render();
              updateBadge();
            }
          })
        : await Api.call('getReminders');
      setServerReminders(res);
      checkSmartAlerts();
    } catch (e) {
      return;   // keep what we had; the next try will refresh it
    }
    render();
    updateBadge();
  }

  /** Forgets plan/loan reminders and negative account alerts (log out). */
  function clearPlans() {
    planReminders = [];
    debtReminders = [];
    negativeAccounts = [];
    extAlerts = {};
    plansLoadedAt = 0;
    if (plansTimer) { clearInterval(plansTimer); plansTimer = null; }
    checkSmartAlerts();
    render();
    updateBadge();
  }

  /** Starts checking for reminders now and every 5 minutes while the app is open. */
  function startPlanPolling() {
    refreshPlans(false);
    if (!plansTimer) plansTimer = setInterval(function () { refreshPlans(true); }, PLANS_POLL_MS);
  }

  /** Renders a reminder list section (plan or loan) safely via textContent. */
  function renderReminderSection(secId, listId, countId, items, getSub, getLabel, onOpen) {
    const sec = $(secId);
    const list = $(listId);
    if (!sec || !list) return false;
    list.textContent = '';
    if (!items.length) { sec.hidden = true; return false; }
    sec.hidden = false;
    const cnt = $(countId);
    if (cnt) cnt.textContent = items.length + (items.length === 1 ? ' item' : ' items');
    items.forEach(function (r) {
      const stage = r.stage || 'tomorrow';
      const row = document.createElement('div');
      row.className = 'notif-plan-row notif-plan-' + stage;
      row.tabIndex = 0;
      const info = document.createElement('div');
      info.className = 'notif-outbox-row-info';
      const t = document.createElement('div');
      t.className = 'notif-outbox-row-title';
      t.textContent = r.title || r.person || '';
      const s = document.createElement('div');
      s.className = 'notif-outbox-row-sub';
      s.textContent = getSub(r);
      info.appendChild(t);
      info.appendChild(s);
      const chip = document.createElement('span');
      chip.className = 'bd-chip notif-plan-chip ' +
        (stage === 'overdue' ? 'bd-st-overdue' : (stage === 'tomorrow' ? 'bd-st-planned' : 'bd-st-partial'));
      chip.textContent = getLabel(r, stage);
      row.appendChild(info);
      row.appendChild(chip);
      const open = function (e) {
        e.stopPropagation();
        close();
        onOpen(r);
      };
      row.addEventListener('click', open);
      row.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e); }
      });
      list.appendChild(row);
    });
    return true;
  }

  /** Draws the plan reminder rows. */
  function renderPlans() {
    return renderReminderSection(
      'notif-section-plans',
      'notif-plans-list',
      'notif-plans-count',
      planReminders,
      function (r) { return r.dueDate + (r.dueTime ? ' \u00B7 ' + r.dueTime : '') + ' \u00B7 ' + r.type; },
      function (r) { return r.label || ''; },
      function (r) { if (window.BudgetView) BudgetView.openPlan(r.planId); }
    );
  }

  /** Draws the loan reminder rows (strictly without monetary amounts or money digits). */
  function renderLoans() {
    return renderReminderSection(
      'notif-section-loans',
      'notif-loans-list',
      'notif-loans-count',
      debtReminders,
      function (r) {
        const typeLabel = r.type === 'Borrowed' ? 'I borrowed' : (r.type === 'Lent' ? 'I lent' : String(r.type || 'Loan'));
        return (r.dueDate ? r.dueDate + ' \u00B7 ' : '') + typeLabel;
      },
      function (r, stage) {
        if (r.label) return r.label;
        return stage === 'overdue' ? 'Overdue' : (stage === 'today' ? 'Due today' : 'Due tomorrow');
      },
      function (r) { if (window.DebtsView && DebtsView.openDebt) DebtsView.openDebt(r.debtId); }
    );
  }

  /** Refreshes offline queue items directly from Queue. */
  async function refreshQueue() {
    try {
      offlineItems = (typeof Queue !== 'undefined' && Queue.all) ? await Queue.all() : [];
    } catch (e) {
      offlineItems = [];
    }
    checkSmartAlerts();
    render();
    updateBadge();
  }

  /** Checks for foreign currency rate issues and monthly rollover notice. */
  function checkSmartAlerts() {
    alerts = [];
    const missingRates = offlineItems.filter(function (i) {
      const p = i.payload || {};
      return p.currency && p.currency !== 'BDT' && (!p.rate || p.rate === 1);
    });
    if (missingRates.length > 0) {
      alerts.push({
        id: 'rate-warning',
        title: '⚠️ Exchange Rate Check',
        desc: missingRates.length + ' offline entry has conversion rate = 1. Click to edit & verify.',
        actionLabel: 'Review Offline Entries →',
        onAction: function () { navigateTo('add', 'pending-box', true); }
      });
    }

    // Monthly rollover notice on days 1 to 3
    const today = new Date();
    if (today.getDate() <= 3) {
      const pName = formatMonthName(prevMonthStr());
      alerts.push({
        id: 'monthly-close',
        title: '🎉 New Month Started',
        desc: pName + ' has ended. Review your monthly savings and report.',
        actionLabel: 'View Reports →',
        onAction: function () {
          if (window.AppShell && AppShell.setLedgerTab) AppShell.setLedgerTab('reports');
          navigateTo('ledger');
        }
      });
    }

    negativeAccounts.forEach(function (acc) {
      const label = (acc && acc.name ? acc.name : 'Account') + (acc && acc.active === false ? ' (Inactive)' : '');
      alerts.push({
        id: 'neg-acc-' + ((acc && acc.id) || label),
        title: '⚠️ Account Balance Negative',
        desc: label + ' balance is negative.',
        actionLabel: 'View Accounts →',
        onAction: function () { navigateTo('dashboard', 'dash-savings-list', true); }
      });
    });

    Object.keys(extAlerts).forEach(function (k) { alerts = alerts.concat(extAlerts[k]); });
  }

  /** Other screens (category limits) hand in their alerts here; key names the source. */
  function setExternalAlerts(key, list) {
    extAlerts[key] = list || [];
    checkSmartAlerts();
    render();
    updateBadge();
  }

  /**
   * ReportsView or DashboardView calls this when report data is loaded.
   * Snapshot reminder triggers specifically on the month-end date (last day of the month),
   * or during the first 7 days of a new month if the previous month has no saved snapshot.
   */
  function checkSnapshotStatus(monthStr, report) {
    if (!report) return;
    const today = new Date();
    const lastDayOfMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
    const isMonthEndDate = today.getDate() === lastDayOfMonth;

    const nowMonth = currentMonthStr();
    const prevMonth = prevMonthStr();

    const isTargetCurrent = (monthStr === nowMonth && isMonthEndDate);
    const isTargetPrev = (monthStr === prevMonth && today.getDate() <= 7);

    if (!isTargetCurrent && !isTargetPrev) {
      if (snapshotTask && snapshotTask.month === monthStr) {
        snapshotTask = null;
        render();
        updateBadge();
      }
      return;
    }

    const s = report.snapshot;
    const mLabel = formatMonthName(monthStr);

    if (!s) {
      snapshotTask = {
        month: monthStr,
        label: mLabel,
        status: 'pending',
        title: '📸 ' + mLabel + ' Snapshot Due' + (isMonthEndDate ? ' Today (Month End)' : ''),
        desc: 'Save ' + mLabel + '’s final balances & totals to your Google Sheet.'
      };
    } else if (!s.matchesLive) {
      snapshotTask = {
        month: monthStr,
        label: mLabel,
        status: 'out-of-sync',
        title: '⚠️ ' + mLabel + ' Snapshot Out of Sync',
        desc: 'Entries were modified since last snapshot. Tap to update snapshot in Sheet.'
      };
    } else {
      if (snapshotTask && snapshotTask.month === monthStr) {
        snapshotTask = null;
      }
    }

    render();
    updateBadge();
  }

  /** Formats a one-line summary for an offline entry preview row. */
  function formatEntrySummary(p) {
    const moneyFn = typeof Ui !== 'undefined' && Ui.money ? Ui.money : function (v) { return String(v); };
    if (typeof Queue !== 'undefined' && Queue.payloadSummary) return Queue.payloadSummary(p, moneyFn);
    if (p && p.fromAccount && p.toAccount) {
      return 'Transfer \u00B7 ' + p.fromAccount + ' \u2192 ' + p.toAccount + ' \u00B7 ' + moneyFn(p.amount) + ' BDT';
    }
    const what = p.category || p.institution || '';
    return p.type + ' \u00B7 ' + moneyFn(p.amount) + ' ' + p.currency + (what ? ' \u00B7 ' + what : '');
  }

  /** Renders the contents of the notification drawer. */
  function render() {
    const outboxSec = $('notif-section-outbox');
    const outboxCount = $('notif-outbox-count');
    const outboxSummary = $('notif-outbox-summary');
    const outboxList = $('notif-outbox-list');
    const sendAllBtn = $('notif-btn-send-all');

    const snapSec = $('notif-section-snapshot');
    const snapTitle = $('notif-snap-title');
    const snapDesc = $('notif-snap-desc');
    const alertsSec = $('notif-section-alerts');
    const alertList = $('notif-alert-list');
    const emptySec = $('notif-empty');

    let hasAny = false;
    const loggedIn = (typeof Api !== 'undefined' && Api.getToken) ? !!Api.getToken() : false;

    // 1. Outbox
    if (outboxSec) {
      if (offlineItems.length > 0) {
        outboxSec.hidden = false;
        hasAny = true;

        if (outboxCount) {
          outboxCount.textContent = offlineItems.length + (offlineItems.length === 1 ? ' entry' : ' entries') + ' waiting';
        }

        if (outboxSummary) {
          if (loggedIn) {
            let totalBdt = 0;
            offlineItems.forEach(function (i) {
              if (typeof Queue !== 'undefined' && Queue.payloadBdt) {
                totalBdt += Queue.payloadBdt(i.payload);
              } else {
                const amt = Number(i.payload.amount) || 0;
                const rate = Number(i.payload.rate) || 1;
                totalBdt += (i.payload.currency === 'BDT' ? amt : amt * rate);
              }
            });
            const formatted = typeof Ui !== 'undefined' && Ui.money ? Ui.money(totalBdt) : String(totalBdt);
            outboxSummary.textContent = '📥 ' + offlineItems.length + ' Offline ' +
              (offlineItems.length === 1 ? 'Entry' : 'Entries') + ' (~ \u09F3 ' + formatted + ')';
          } else {
            outboxSummary.textContent = '🔒 ' + offlineItems.length + ' Offline ' +
              (offlineItems.length === 1 ? 'Entry' : 'Entries') + ' (Unlock PIN to manage)';
          }
        }

        if (outboxList) {
          outboxList.innerHTML = '';
          if (loggedIn) {
            offlineItems.forEach(function (item) {
              const p = item.payload || {};
              const row = document.createElement('div');
              row.className = 'notif-outbox-row';
              row.title = 'Click to edit or manage this offline entry';

              const info = document.createElement('div');
              info.className = 'notif-outbox-row-info';

              const t = document.createElement('div');
              t.className = 'notif-outbox-row-title';
              t.textContent = formatEntrySummary(p);
              info.appendChild(t);

              const sub = document.createElement('div');
              sub.className = 'notif-outbox-row-sub';
              const statusTxt = item.status === 'rejected'
                ? 'Rejected: ' + (item.error || 'Check details')
                : (item.hold ? 'Draft (Hold) · Tap to edit' : (navigator.onLine ? 'Ready to send' : 'Waiting for internet'));
              sub.textContent = (p.date || '') + ' · ' + statusTxt;
              info.appendChild(sub);

              row.appendChild(info);

              const tag = document.createElement('span');
              tag.className = 'btn ghost small';
              tag.style.padding = '3px 8px';
              tag.style.fontSize = '0.75rem';
              tag.textContent = item.status === 'rejected' ? 'Fix' : '✏️ Edit';
              row.appendChild(tag);

              row.addEventListener('click', async function (e) {
                e.stopPropagation();
                close();
                if (item.status === 'rejected' && typeof EntryForm !== 'undefined' && EntryForm.loadDraft) {
                  if (typeof Queue !== 'undefined' && Queue.remove) await Queue.remove(item.entryId);
                  EntryForm.loadDraft(item.payload, item.lineErrors, item.error, item.errorField);
                } else if (typeof EntryForm !== 'undefined' && EntryForm.startEditOffline) {
                  EntryForm.startEditOffline(item);
                } else {
                  navigateTo('add', 'pending-box', true);
                }
              });

              outboxList.appendChild(row);
            });
          }
        }

        if (sendAllBtn) {
          sendAllBtn.hidden = !(navigator.onLine && loggedIn);
        }
      } else {
        outboxSec.hidden = true;
      }
    }

    // 1b. Plan reminders & 1c. Loan reminders
    if (renderPlans()) hasAny = true;
    if (renderLoans()) hasAny = true;

    // 2. Snapshot
    if (snapSec) {
      if (snapshotTask) {
        snapSec.hidden = false;
        hasAny = true;
        if (snapTitle) snapTitle.textContent = snapshotTask.title;
        if (snapDesc) snapDesc.textContent = snapshotTask.desc;
      } else {
        snapSec.hidden = true;
      }
    }

    // 3. Alerts
    if (alertsSec && alertList) {
      alertList.innerHTML = '';
      if (alerts.length > 0) {
        alertsSec.hidden = false;
        hasAny = true;
        alerts.forEach(function (a) {
          const item = document.createElement('div');
          item.className = 'notif-alert-item';
          item.style.marginBottom = '8px';

          const title = document.createElement('div');
          title.className = 'notif-item-title';
          title.textContent = a.title;
          item.appendChild(title);

          const desc = document.createElement('p');
          desc.className = 'notif-section-desc';
          desc.textContent = a.desc;
          item.appendChild(desc);

          if (a.actionLabel && a.onAction) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn ghost small';
            btn.style.marginTop = '6px';
            btn.textContent = a.actionLabel;
            btn.addEventListener('click', function (e) {
              e.stopPropagation();
              a.onAction();
            });
            item.appendChild(btn);
          }
          alertList.appendChild(item);
        });
      } else {
        alertsSec.hidden = true;
      }
    }

    // 4. Empty state
    if (emptySec) {
      emptySec.hidden = hasAny;
    }
  }

  function open() {
    wire();
    refreshQueue();
    refreshPlans(true);
    const overlay = $('notif-drawer-overlay');
    if (overlay) overlay.hidden = false;
  }

  function close() {
    const overlay = $('notif-drawer-overlay');
    if (overlay) overlay.hidden = true;
  }

  function toggle() {
    const overlay = $('notif-drawer-overlay');
    if (overlay && !overlay.hidden) {
      close();
    } else {
      open();
    }
  }

  function wire() {
    if (wired) return;
    wired = true;

    // Bell button
    const bellBtn = $('btn-top-notif');
    if (bellBtn) {
      bellBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        toggle();
      });
    }

    // Net-pill icon also opens notifications
    const netPill = $('net-pill');
    if (netPill) {
      netPill.addEventListener('click', function (e) {
        e.stopPropagation();
        open();
      });
    }

    // Close button
    const closeBtn = $('notif-btn-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        close();
      });
    }

    // Overlay background click
    const overlay = $('notif-drawer-overlay');
    if (overlay) {
      overlay.addEventListener('click', function (e) {
        if (e.target === overlay) close();
      });
    }

    // Escape key
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && overlay && !overlay.hidden) {
        close();
      }
    });

    // Clicking anywhere on the Offline Outbox notification section opens the Offline page
    const outboxSec = $('notif-section-outbox');
    if (outboxSec) {
      outboxSec.addEventListener('click', function (e) {
        if (e.target.closest('button')) return;
        navigateTo('add', 'pending-box', true);
      });
    }

    // Send All Now inside Drawer
    const sendAllBtn = $('notif-btn-send-all');
    if (sendAllBtn) {
      sendAllBtn.addEventListener('click', async function (e) {
        e.stopPropagation();
        sendAllBtn.disabled = true;
        sendAllBtn.textContent = 'Syncing...';
        try {
          if (typeof Sync !== 'undefined' && Sync.sendAll) {
            await Sync.sendAll();
          } else if (typeof Sync !== 'undefined' && Sync.run) {
            await Sync.run({ releaseHold: true });
          }
        } finally {
          sendAllBtn.disabled = false;
          sendAllBtn.textContent = '🚀 Send All Now';
          refreshQueue();
        }
      });
    }

    // Open Offline Page button inside Drawer
    const viewOutboxBtn = $('notif-btn-view-outbox');
    if (viewOutboxBtn) {
      viewOutboxBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        navigateTo('add', 'pending-box', true);
      });
    }

    // Clicking Snapshot notification section or button goes to Ledger > Reports -> Snapshot
    const snapSec = $('notif-section-snapshot');
    if (snapSec) {
      snapSec.addEventListener('click', function (e) {
        if (e.target.closest('button')) return;
        if (window.AppShell && AppShell.setLedgerTab) AppShell.setLedgerTab('reports');
        navigateTo('ledger', 'r-snap-btn', false);
      });
    }
    const goSnapBtn = $('notif-btn-go-snap');
    if (goSnapBtn) {
      goSnapBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (window.AppShell && AppShell.setLedgerTab) AppShell.setLedgerTab('reports');
        navigateTo('ledger', 'r-snap-btn', false);
      });
    }

    // Global listeners
    window.addEventListener('queue-changed', refreshQueue);
    window.addEventListener('online', refreshQueue);
    window.addEventListener('offline', refreshQueue);
  }

  function init() {
    wire();
    refreshQueue();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }

  const api = {
    init: init,
    open: open,
    close: close,
    toggle: toggle,
    refreshQueue: refreshQueue,
    refreshPlans: refreshPlans,
    setExternalAlerts: setExternalAlerts,
    clearPlans: clearPlans,
    startPlanPolling: startPlanPolling,
    checkSnapshotStatus: checkSnapshotStatus
  };

  if (typeof window !== 'undefined') {
    window.NotificationsManager = api;
  }

  return api;
})();
