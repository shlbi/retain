import { openCallEditor } from './call-editor.js';
import { METRICS, DEFAULT_GOALS, dayKey } from './model.js';
import { tallyForCall, metricsForDay, previewTally } from './tally.js';
import { createTallyEntry } from './entry-tally.js';
import { groupedRows, groupedTable, groupedCsv } from './tally-history.js';
import { openStore, apiRequest, validDay } from './storage.js';
import { historyEditor, readHistoryEditor, outcomeEditor } from './history-editor.js';
import { createGameLibrary } from './arcade-ui.js';
import { createGames } from './games.js';
import { createTeamGoals, displayRoster } from './team.js';
import { displayAdminStats } from './performance.js';
import { validateTallyState, validateTeamReport } from './tally-validation.js';
import { signupRules } from './signup-rules.js';
import { createAccountManagement } from './accounts.js';
import { createNamedTeams } from './named-teams.js';

const paths = {
  agents:'<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2m1-15a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 4v2"/>',
  overview:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  calls:'<path d="M8 3H5a2 2 0 0 0-2 2c0 8.8 7.2 16 16 16a2 2 0 0 0 2-2v-3l-5-2-2 2a14 14 0 0 1-6-6l2-2-2-5Z"/>',
  target:'<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r=".7"/>',
  internet:'<path d="M3 8a15.5 15.5 0 0 1 18 0M6 12a10 10 0 0 1 12 0m-9 4a4.5 4.5 0 0 1 6 0"/><circle cx="12" cy="20" r=".6"/>',
  tv:'<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  phone:'<path d="M7 3H5a2 2 0 0 0-2 2c0 8.8 7.2 16 16 16a2 2 0 0 0 2-2v-2l-5-2-2 2a15 15 0 0 1-7-7l2-2-2-5Z"/>',
  mobile:'<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M10 5h4m-3 14h2"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',minus:'<path d="M5 12h14"/>',check:'<path d="m5 12 4 4L19 6"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>',
  help:'<circle cx="12" cy="12" r="9"/><path d="M9.6 9a2.5 2.5 0 0 1 4.8.8c0 1.8-2.4 1.9-2.4 3.7m0 3h.01"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',
  'arrow-right':'<path d="M4 12h15m-5-5 5 5-5 5"/>',
  'arrow-up-right':'<path d="M6 18 18 6M6 6h12v12"/>',
  chevron:'<path d="m9 6 6 6-6 6"/>',
  download:'<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>',
  lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/>',
  layers:'<path d="m12 3 10 5-10 5L2 8l10-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  sparkles:'<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Zm8-1v4m-2-2h4"/>',
  leaf:'<path d="M19 4C6 2 2 10 7 16s15 2 12-12Z"/><path d="M5 21 16 10"/>',
  disconnect:'<path d="M4 13a13 13 0 0 1 16 0v5h-5v-4a12 12 0 0 0-6 0v4H4v-5Zm4-9 8 5M16 4 8 9"/>'
};
/** Resolve a stable DOM id. */
const $ = id => document.getElementById(id);
function emptyState() { return {version:4, days:[], goals:{...DEFAULT_GOALS}}; }
let state = emptyState();
let repo, ready=false, busy=false, view='today', filter='all', page=0, allHistory=false;
let selectedDay=dayKey(), previousDay=selectedDay, lastFocus=null, toastTimer;
let sessionUser=null, authMode='login', authBusy=false, sessionEpoch=0, sessionRequest=0, authenticating=false;
let pendingRead=null;
const pendingIncrements = new Map();
let requestedView = location.hash.slice(1);
const adminGames = createGameLibrary({root:document.getElementById('admin-games'),request:apiRequest,actor:()=>sessionUser?.id,admin:true});
const games = createGames({apiRequest,onOpen:() => { if (view !== 'today') setView('today'); }});
let teamContext = {role:'agent',agents:[]}, selectedAgentId = '', adminRequest = 0;
let adminSection = 'performance';
const adminActor = () => teamContext.role === 'admin' ? sessionUser?.id : null;
const adminRequestFor = (action,data) => {
  const actor = adminActor();
  if (!actor) throw new Error('An admin account is required.');
  return apiRequest(action,data,actor);
};
const accountManagement = createAccountManagement(adminRequestFor,adminActor);
const namedTeams = createNamedTeams(adminRequestFor,adminActor);
const teamGoals = createTeamGoals(async (agentIds,goals) => {
  if (teamContext.role !== 'supervisor' || !sessionUser) throw new Error('Only supervisors can assign goals.');
  const actor = sessionUser.id;
  const result = await apiRequest('teamGoals',{agentIds,goals},actor);
  if (sessionUser?.id === actor) {
    pendingRead = null;
    await syncFromStorage();
  }
  return result;
});
const watchingTeam = () => teamContext.role === 'supervisor';
// A null selection is the whole named team. An empty string means no scope is available yet.
const showingTeamReport = () => watchingTeam() && selectedAgentId === null;
const canLog = () => !!sessionUser && !watchingTeam();
const selectedAgent = () => teamContext.agents.find(agent => agent.id === selectedAgentId);

const entry = createTallyEntry({submit:submitTally, onClose:closeEntry, icon});

const PAGE_SIZE=50;
const channel=typeof BroadcastChannel==='function' ? new BroadcastChannel('call-workspace-v4') : null;

/** Render locally defined outline icons. */
function icon(name){return `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name]||paths.info}</svg>`;}
function currentDay() {
  return state.days.find(summary => summary.day === selectedDay);
}
function historyRows() {
  const day = currentDay();
  if (allHistory) return groupedRows(state.days, filter);
  return groupedRows(day ? [day] : [], filter);
}
function percent(value){return value===null?'—':Number(value.toFixed(1)).toLocaleString('en-US');}

function goalLabel(m) {
  if (m.goal !== null) return 'Goal '+m.goal+'%';
  if (!ready) return '';
  return state.memberCount ? 'Goals vary' : 'No assigned goal';
}
function neededLabel(m){if(m.goal===null)return '';if(m.reached)return 'Goal reached';if(m.needed===null)return 'See goal details';return `${m.needed} ${m.unit}${m.needed===1?'':'s'} to goal`;}
/** Show the underlying counts beside each rate. */
function countLabel(m) {
  const unit = m.opportunityUnit, total = `${m.total} ${unit}${m.total === 1 ? '' : 's'}`;
  if (!m.total) return `No eligible ${unit}s yet`;
  const result = ['sales','orders'].includes(m.key) ? m.unit + (m.successes === 1 ? '' : 's') : 'saved';
  return `${m.successes} ${result} / ${total}`;
}
/** Keep all write controls locked until storage is ready or a transaction finishes. */
function setBusy(value) {
  busy = value;
  entry.busy(value || !ready || !canLog());
}
/** Display a lasting storage error rather than falsely claiming a save succeeded. */
function storageError(message){$('storage-banner').textContent=message;$('storage-banner').hidden=false;$('storage-status').textContent='Storage needs attention';}
async function writeToStore(operation) {
  if (!canLog() || !ready || busy || !repo) throw new Error('Cloud storage is unavailable. Try again when connected.');
  const epoch = sessionEpoch;
  pendingRead = null;
  setBusy(true);
  try {
    const result = await operation(repo);
    if (sessionEpoch !== epoch) throw new Error('Your sign-in changed. Reload your saved totals.');
    $('storage-banner').hidden = true;
    $('storage-status').textContent = 'Saved to your account';
    channel?.postMessage({userId:sessionUser.id});
    return result;
  } finally {
    if (sessionEpoch === epoch) setBusy(false);
  }
}

async function submitTally(draft, token, day, retry) {
  const delta = tallyForCall(draft);
  const epoch = sessionEpoch;
  try {
    const updated = await writeToStore(source => {
      $('storage-status').textContent = 'Saving…';
      // An uncertain submission may already be reflected in a fresh cloud read.
      if (!retry && selectedDay === day) renderDashboard(previewTally(currentDay(), day, delta));
      return source.tally(day, delta, token);
    });
    state.days = [...state.days.filter(item => item.day !== updated.day), updated];
    selectedDay = updated.day;
    games.scoreChanged();
    showToast('Daily tally saved');
  } catch (error) {
    if (epoch === sessionEpoch) $('storage-status').textContent = 'Save unconfirmed';
    throw error;
  } finally {
    if (epoch === sessionEpoch) renderDashboard();
  }
}

function reportMetrics(day,goals) {
  const rows = metricsForDay(day,goals);
  return METRICS.map(metric => ({...rows.find(row => row.key === metric.key),label:metric.label}));
}
function renderDashboard(day = currentDay()){
  const metrics = reportMetrics(day, state.goals);
  const stats = [['calls',day?.calls,'Calls logged'],['leaf',day?.savedCalls,'Calls saved'],['mobile',day?.mobileOrders,'Mobile orders'],['sparkles',day?.mobileLines,'Mobiles sold']];
  $('summary-strip').innerHTML=stats.map(([name,n,label])=>`<div class="summary-item"><span class="summary-icon">${icon(name)}</span><div class="summary-content"><strong>${n ?? 0}</strong><span>${label}</span></div></div>`).join('');
  const circumference=2*Math.PI*56;
  $('rings-grid').innerHTML=metrics.map(m=>`<button class="ring-card" data-metric="${m.key}" style="--ring-color:${m.color}" aria-label="${m.label}: ${m.rate===null?'no eligible '+m.opportunityUnit+'s':percent(m.rate)+' percent'}. ${goalLabel(m)}. ${neededLabel(m)}"><div class="ring-visual"><svg class="ring-svg" viewBox="0 0 132 132" aria-hidden="true"><circle class="ring-track" cx="66" cy="66" r="56"/><circle class="ring-progress" cx="66" cy="66" r="56" stroke-dasharray="${circumference}" stroke-dashoffset="${circumference*(1-m.progress)}"/></svg><span class="ring-center"><span class="ring-value">${percent(m.rate)}${m.rate===null?'':'<span>%</span>'}</span><span class="ring-goal">${goalLabel(m)}</span><span class="ring-needed">${m.reached?icon('check'):''}${neededLabel(m)}</span></span></div><span class="ring-title">${m.label}</span><span class="ring-count">${countLabel(m)}</span></button>`).join('');
  const targets = metrics.filter(m=>m.goal!==null);
  $('goals-reached').innerHTML = targets.length ? icon('check')+`${targets.filter(m=>m.reached).length} of ${targets.length} ${showingTeamReport()?'shared ':''}goals reached`
    : ready ? (state.memberCount ? 'No shared goals' : 'No assigned goals') : '';
  $('nav-count').textContent = state.days.reduce((n, item) => n + item.calls, 0);
  const rows = groupedRows(day ? [day] : []);
  $('recent-count').textContent = rows.length;
  $('recent-calls').innerHTML = groupedTable(rows.slice(0, 5), {editable:canLog() && ready && !busy});

  renderDate();renderCallLog();
}
function renderCallLog() {
  const filtered = historyRows();
  document.querySelector('[data-action="last-call-date"]').hidden = !ready || !canLog();
  document.querySelector('[data-action="export"]').disabled = !ready;

  document.querySelector('[data-action="edit-day"]').hidden = allHistory || !canLog() || !ready || !currentDay();
  const pages=Math.max(1,Math.ceil(filtered.length/PAGE_SIZE));page=Math.min(page,pages-1);
  $('all-calls').innerHTML=groupedTable(filtered.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE), {showDate:allHistory,editable:canLog() && ready,increment:true});
  $('table-footer').textContent=`${filtered.length} outcome group${filtered.length===1?'':'s'} · ${allHistory?'All dates':selectedDay}`;
  $('pagination').innerHTML=pages>1?`<button class="button secondary" data-action="previous-page" ${page===0?'disabled':''}>Previous</button><span>Page ${page+1} of ${pages}</span><button class="button secondary" data-action="next-page" ${page===pages-1?'disabled':''}>Next</button>`:'';
  document.querySelectorAll('[data-filter]').forEach(el=>{el.classList.toggle('active',el.dataset.filter===filter);el.setAttribute('aria-pressed',String(el.dataset.filter===filter));});
  document.querySelector('[data-action="all-history"]').setAttribute('aria-pressed',String(allHistory));
}

/** Drop private report data on logout or when a role is withdrawn mid-session. */
function clearAdminReport() {
  adminRequest++;
  $('admin-report').hidden = true;
  $('admin-status').textContent = '';
  $('admin-report').replaceChildren();
}
function setAdminSection(section, load = true) {
  if (adminSection === 'games' && section !== 'games') adminGames.clear();
  if (adminSection === 'accounts' && section !== 'accounts') accountManagement.leave();
  adminSection = section;
  for (const name of ['accounts','performance','teams','games']) {
    $('admin-'+name).hidden = section !== name;
    const button = $('admin-open-'+name);
    if (name === section) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  }
  if (load && view === 'admin' && adminActor()) {
    if (section === 'accounts') accountManagement.refresh();
    else if (section === 'games') adminGames.open();
    else if (section === 'teams') namedTeams.refresh();
    else loadAdminStats();
  }
}
function markReportSelection() {
  $('workspace-team-report').setAttribute('aria-pressed',String(showingTeamReport()));
  displayRoster(teamContext.agents,selectedAgentId);
}

function clearReport() {
  ready = false;
  page = 0;
  state = emptyState();
  if (showingTeamReport()) state.goals = Object.fromEntries(METRICS.map(metric => [metric.key,null]));
  $('detail-dialog').close();
  renderDashboard();
}

function applyRole(context) {
  const oldContext = teamContext, oldRole = oldContext.role, oldAgent = selectedAgentId;
  if (oldRole === 'admin' && context.role !== 'admin') {
    clearAdminReport();
    accountManagement.reset();
    namedTeams.reset();
    setAdminSection('performance',false);
  }
  if (oldRole === 'supervisor' && context.role !== 'supervisor') teamGoals.reset();
  teamContext = context;
  if (sessionUser) games.openSession(sessionUser,context.role,context.teamName,context.supervisorId);
  const supervisor = watchingTeam(), admin = context.role === 'admin';
  $('workspace-team-name').textContent = context.teamName || '';
  $('workspace-team-name').hidden = supervisor || !context.teamName;
  $('team-report-name').textContent = context.teamName || '';
  $('workspace-team-report').hidden = !supervisor || !context.teamName;
  $('workspace-team-report').setAttribute('aria-label','View team report for '+(context.teamName || 'your team'));
  if (!supervisor) selectedAgentId = '';
  else if (!(showingTeamReport() && context.teamName) && !selectedAgent()) {
    selectedAgentId = context.agents[0]?.id ?? (context.teamName ? null : '');
  }
  $('workspace-view').classList.toggle('supervising',supervisor);
  $('team-picker').hidden = !supervisor;
  if (supervisor && oldRole !== 'supervisor') $('team-picker').open = true;
  markReportSelection();
  teamGoals.update(context.agents);
  document.querySelector('.entry-column').hidden = supervisor;
  document.querySelectorAll('[data-view="goals"]').forEach(button => button.hidden = !supervisor);
  document.querySelectorAll('[data-view="admin"]').forEach(button => button.hidden = !admin);
  const teamChanged = showingTeamReport() && (context.teamName !== oldContext.teamName ||
    context.agents.length !== oldContext.agents.length || context.agents.some((agent,i) => agent.id !== oldContext.agents[i].id));
  if (oldRole !== context.role || oldAgent !== selectedAgentId || teamChanged) {
    closeEntry();
    clearReport();
    setView(view,false);
  }
}
function setView(next,scroll=true) {
  if (scroll) requestedView = null;
  const previous = view;
  const allowed = ['today','calls'];
  if (watchingTeam()) allowed.push('goals');
  if (teamContext.role === 'admin') allowed.push('admin');
  view = allowed.includes(next) ? next : 'today';
  if (previous === 'admin' && view !== 'admin') accountManagement.leave();
  for (const name of ['today','calls','goals','admin']) $('view-'+name).hidden = view !== name;
  document.querySelectorAll('.desktop-nav [data-view],.mobile-nav [data-view]').forEach(el => {
    el.classList.toggle('active',el.dataset.view===view);
    if (el.dataset.view===view) el.setAttribute('aria-current','page');
    else el.removeAttribute('aria-current');
  });
  const name = selectedAgent()?.username;
  const team = showingTeamReport(), teamName = teamContext.teamName;
  const count = state.memberCount ?? teamContext.agents.length;
  const teamDescription = count ? 'Combined results for '+count+' team member'+(count === 1 ? '.' : 's.') : 'No agents are assigned to this team yet.';
  const titles = {
    today: ['Overview',team ? teamName+' team overview' : watchingTeam() ? (name ? name+'’s overview' : 'Team overview') : 'Your day, at a glance.',
      team ? teamDescription : watchingTeam() ? (name ? 'Daily outcomes and progress toward assigned goals.' : 'No agents are assigned to your team yet.') : 'Every conversation counts. See how yours add up.'],
    calls: ['Call log',team ? teamName+' team call log' : watchingTeam() ? (name ? name+'’s call log' : 'Team call log') : 'Your call log.', team ? teamDescription : 'Daily counts by outcome and service.'],
    goals: ['Goals','Team goals','Review all targets and save them for your team or selected agents.'],
    admin: ['Admin','Admin',adminSection === 'games' ? 'Manage game access and schedule a team round.' : adminSection === 'accounts' ? 'Review requests and manage account access.' : adminSection === 'teams' ? 'Choose supervisors and manage their teams.' : 'See how agents use the tracker and how the app responds.']
  };
  const [label,title,description] = titles[view];
  $('breadcrumb-label').textContent=label;
  $('page-title').textContent=title;
  $('page-description').textContent=description;
  const isReport = view === 'today' || view === 'calls';
  document.querySelector('.date-control').hidden = !isReport;
  document.querySelector('.add-call').hidden = !canLog() || !isReport;
  history.replaceState(null,'','#'+view);
  if (scroll) {
    const scroller = $('workspace-view').classList.contains('games-split') ? document.querySelector('.app-shell') : window;
    scroller.scrollTo({top:0,behavior:'instant'});
  }
  if (view==='admin' && previous!=='admin') setAdminSection(adminSection);
}

async function loadAdminStats() {
  if (!sessionUser || teamContext.role !== 'admin') return;
  const request = ++adminRequest, epoch = sessionEpoch;
  $('admin-status').textContent = 'Loading report…';
  try {
    const stats = await apiRequest('adminPerformance',undefined,sessionUser.id);
    if (epoch !== sessionEpoch || request !== adminRequest || teamContext.role !== 'admin') return;
    displayAdminStats(stats);
    $('admin-report').hidden = false;
    $('admin-status').textContent = '';
  } catch(error) {
    if (epoch !== sessionEpoch || request !== adminRequest) return;
    $('admin-report').hidden = true;
    $('admin-status').textContent = error.message || 'Could not load the report.';
  }
}

/** Make everything behind the phone entry sheet unavailable to keyboard and assistive navigation. */
function setBackgroundInert(value){document.querySelectorAll('.sidebar,.topbar,.games-dock,.page-heading,.date-control,.summary-strip,.goals-panel,.recent-panel,.page-footer,.mobile-nav').forEach(el=>el.inert=value);}
/** The phone sheet is only needed in the standalone workspace. Split view keeps entry inline. */
function openEntry(){
 if(!canLog())return;
 if(!ready)return showToast('Storage is not ready. Check the message above.');
 selectedDay=dayKey();allHistory=false;page=0;renderDashboard();if(view!=='today')setView('today');lastFocus=document.activeElement;
 if(window.matchMedia('(max-width: 760px)').matches && !$('workspace-view').classList.contains('games-split')){document.body.classList.add('entry-open');$('entry-backdrop').hidden=false;$('entry-panel').setAttribute('role','dialog');$('entry-panel').setAttribute('aria-modal','true');setBackgroundInert(true);}else $('entry-panel').scrollIntoView({block:'nearest',behavior:'smooth'});
 requestAnimationFrame(() => entry.focus());
}
/** Close the sheet while retaining a draft for the next opening. */
function closeEntry(){
 const wasSheet = document.body.classList.contains('entry-open');
 document.body.classList.remove('entry-open');$('entry-backdrop').hidden=true;$('entry-panel').removeAttribute('role');$('entry-panel').removeAttribute('aria-modal');setBackgroundInert(false);
 if(wasSheet && lastFocus?.isConnected && !lastFocus.closest('[hidden]')) lastFocus.focus({preventScroll:true});
 lastFocus = null;
}
function showToast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => $('toast').hidden=true, 4500);
}

/** Open a native modal for metric details and calculation rules. */
function showDialog(title,content){$('dialog-content').innerHTML=`<div class="dialog-heading"><h2 id="dialog-title">${title}</h2><button class="icon-button" data-action="close-dialog" aria-label="Close dialog">${icon('close')}</button></div><div class="dialog-body">${content}</div>`;if(!$('detail-dialog').open)$('detail-dialog').showModal();}
/** Explain the exact implemented reporting rules without claiming official company definitions. */
function showHelp() {
  showDialog('How your numbers work', `
    <div class="rule-example"><strong>Three services, two kept</strong><p>A customer keeps video and voice and disconnects internet. The account gets <span class="badge downgrade">TP → DP</span>. Video and voice each earn a save. Internet records a loss. The play rates stay the same.</p></div>
    <div class="help-rule"><strong>Single, double and triple play</strong><p>Keeping every original service earns SPS, DPS or TPS. Disconnecting every original service earns SPD, DPD or TPD. The starting service count determines the play. TPS requires exactly three starting services.</p>
    <p>Partial saves show how the original service count changed (DP → SP, TP → DP or TP → SP). Four-service accounts and partial bundle saves are excluded from SPS, DPS and TPS.</p></div>
    <div class="help-rule"><strong>Services kept, disconnected or added</strong><p>Each account contributes one opportunity per original service. Keeping it earns a save. Adding a new service also earns one save and one opportunity for that service. An addition leaves the original play result intact.</p></div>
    <div class="help-rule"><strong>Multiple accounts and washes</strong><p>Log every account handled on a call together. When two accounts start with the same service mix and one is fully saved while the other fully disconnects, they pair as a wash. Their original services and plays are excluded from save rates. Other accounts and added services still count.</p>
    <p>Subscriber save counts each eligible account that kept at least one original service. SP Internet measures retention on accounts that started with internet only.</p></div>
    <div class="help-rule"><strong>Mobile orders and lines</strong><p>One order can contain 1–12 lines. Two orders with three lines each count as two orders and six lines. Both rates divide by all logged calls, including washes. Mobile line save uses ending lines capped at starting lines, divided by starting lines. Accounts without recorded balances and wash pairs are excluded. A replacement sale leaves a 3-to-3 balance at 100%.</p></div>
    <div class="help-rule"><strong>Daily goals</strong><p>Reports use Eastern time. Each ring closes when its rate reaches your target. Remaining saves assume every next eligible account or call succeeds. Sales estimates assume one new order or line per next call.</p></div>
    ${watchingTeam() ? '<div class="help-rule"><strong>Team reports</strong><p>Select the team name to combine the current roster’s counts for each date. Rates use combined successes and opportunities. Each metric with the same target for every member shows progress toward that shared goal.</p></div>' : ''}
    <div class="help-rule"><strong>Saved history</strong><p>Each submission updates your daily totals in Supabase. Accounts with the same outcome and service tags share a row. Mobile orders and lines have their own daily total. Refresh or sign in on another device to see confirmed saves. Use +1 account on an outcome row to count another account with the same tags. A wash adds one matched pair. Change last call date moves the most recently logged call with its accounts and sales. Choose Edit call to change one call’s services, accounts, mobile sales or report date, or remove the call. When calls share a date, select the original account outcomes if prompted. You can correct services without assigning the day’s mobile sales to a call. To change sales, move the call or remove it, confirm its original orders and lines. Use Edit day totals for a bulk correction.</p></div>
    <div class="dialog-actions"><button class="button primary" data-action="close-dialog">Done</button></div>`);
}
/** Show the numerator, denominator, and assumptions behind a circle. */
function showMetric(key) {
  const m = reportMetrics(currentDay(),state.goals).find(metric => metric.key === key);
  if (!m || !ready) return;
  let advice;
  if (m.goal === null) {
    advice = state.memberCount ? 'Team members have different targets for this metric. Open an agent’s overview to see their progress.' : 'A shared target appears when agents are assigned to the team.';
  } else if (m.reached) {
    advice = showingTeamReport() ? 'The team has reached its shared goal.' : 'This goal has been reached.';
  } else if (m.needed === null) {
    advice = ['sales','orders'].includes(key)
      ? 'Additional orders or lines on future calls can close this gap. One on each new call alone cannot reach an exact 100% target after a missed call.'
      : 'After a loss, an exact 100% save rate cannot be reached with a finite number of new eligible opportunities on this date.';
  } else {
    advice = `${m.needed} more ${m.unit}${m.needed===1?'':'s'} on consecutive eligible ${m.opportunityUnit}s would reach the ${m.goal}% goal. Each enters the denominator.`;
  }
  const converted = currentDay()?.saleCalls ?? 0;
  showDialog(m.label,`<div style="--ring-color:${m.color}" class="metric-detail-value">${percent(m.rate)}${m.rate===null?'':'%'}<small>${goalLabel(m)}</small></div><div class="metric-facts"><div><strong>${m.successes}</strong><span>${key==='sales'?'Mobiles sold':key==='orders'?'Mobile orders':'Saves'}</span></div><div><strong>${m.total}</strong><span>Eligible ${m.opportunityUnit}s</span></div></div><div class="help-rule"><strong>How it's calculated</strong><p>${m.description}</p>${key==='sales'?`<p>Calls with a sale: ${converted} / ${m.total} (${m.total?percent(converted/m.total*100):'—'}%). This is separate from the line-based rate above.</p>`:''}</div><div class="rule-example">${advice}</div><div class="dialog-actions">${watchingTeam() ? '<button class="button secondary" data-action="metric-goals">Team goals</button>' : ''}<button class="button primary" data-action="close-dialog">Done</button></div>`);
}

/** Download a local file without sending records over the network. */
function download(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);}
/** Export the selected date or all-date history, including mobile line quantities. */
function exportCalls() {
  if (!ready) return;
  const rows = historyRows();
  download(new Blob([groupedCsv(rows)], {type:'text/csv;charset=utf-8;'}), `${showingTeamReport()?'team':'daily'}-tallies-${allHistory?'all-dates':selectedDay}.csv`);
  showToast('Grouped totals exported');
}

// Keys live only for an unconfirmed click. Repeating it checks the original write receipt.
async function addGroupAccount(day, index) {
  if (!ready || busy || !canLog()) return;
  const source = state.days.find(item => item.day === day);
  const group = source?.groups[index];
  if (!group) return;
  const actor = sessionUser.id, epoch = sessionEpoch;
  const tagsOnly = ({count, ...tags}) => tags;
  const tags = tagsOnly(group);

  async function increment(partner = null) {
    if (epoch !== sessionEpoch || busy || !canLog()) return;
    const key = JSON.stringify([day, tags, partner]);
    const requestId = pendingIncrements.get(key) ?? crypto.randomUUID();
    pendingIncrements.set(key, requestId);
    try {
      await writeToStore(() => apiRequest('addGroupAccount',{day,tags,partner,requestId},actor));
    } catch (error) {
      if (epoch !== sessionEpoch) return;
      if (!['NETWORK','STORAGE'].includes(error.code)) pendingIncrements.delete(key);
      throw error;
    }
    pendingIncrements.delete(key);
    if (epoch !== sessionEpoch) return;
    if ($('log-shortcut-form')) $('detail-dialog').close();
    await syncFromStorage();
    if (epoch === sessionEpoch) showToast(partner ? '1 wash pair added' : '1 account added');
  }

  if (!group.washed) return increment();
  const partners = source.groups.filter(candidate => candidate.washed &&
    candidate.before.join() === group.before.join() && Boolean(candidate.kept.length) !== Boolean(group.kept.length));
  if (!partners.length) throw new Error('Refresh the call log to load the matching wash outcome.');
  if (partners.length === 1) return increment(tagsOnly(partners[0]));
  showDialog('Add a wash pair', '<form id="log-shortcut-form"><label>Matching outcome<select required></select></label><p role="alert"></p><div class="dialog-actions"><button class="button primary">Add wash pair</button></div></form>');
  const form = $('log-shortcut-form'), select = form.querySelector('select');
  select.add(new Option('Choose an outcome',''));
  const rows = groupedRows([source]);
  partners.forEach((candidate,i) => {
    const row = rows.find(row => row.groupIndex === source.groups.indexOf(candidate));
    const label = [row.outcome, ...row.kept.map(s => s+' kept'), ...row.disconnected.map(s => s+' disconnected'),
      ...row.added.map(s => s+' added'), ...(row.lineStart === undefined ? [] : [`Mobile lines ${row.lineStart} → ${row.lineEnd}`])];
    select.add(new Option(label.join(' · '),String(i)));
  });
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || !select.value) return;
    try { await increment(tagsOnly(partners[Number(select.value)])); }
    catch (error) { form.querySelector('[role="alert"]').textContent = error.message; }
  };
}

async function changeLastCallDate() {
  if (!ready || busy || !canLog()) return;
  const actor = sessionUser.id, epoch = sessionEpoch;
  showDialog('Change last call date','<div id="last-call-status" role="status">Loading your last call…</div>');
  const status = $('last-call-status');
  const active = () => epoch === sessionEpoch && $('detail-dialog').open && status.isConnected;
  let last;
  try { last = await apiRequest('lastCall',undefined,actor); }
  catch (error) { if (active()) status.textContent = error.message; return; }
  if (!active()) return;
  if (!last) {
    status.textContent = state.days.length
      ? 'This history is grouped. Use Edit call on the original outcome row to move a past call. Your next logged call will appear here automatically.'
      : 'Log a call first. You can change its report date here after saving.';
    return;
  }
  showDialog('Change last call date','<form id="log-shortcut-form"><p id="last-call-summary"></p><label>Report date (Eastern)<input name="day" type="date" required></label><p role="alert"></p><div class="dialog-actions"><button type="button" class="button secondary" data-action="close-dialog">Cancel</button><button class="button primary" type="submit" disabled>Save date</button></div></form>');
  const form = $('log-shortcut-form'), input = form.elements.day, save = form.querySelector('[type="submit"]');
  $('last-call-summary').textContent = 'Your last call was logged for '+last.day+'. Its accounts and mobile sales move together.';
  input.value = last.day;
  input.max = dayKey();
  input.oninput = () => { save.disabled = !input.validity.valid || input.value === last.day; };
  let attempt;
  input.focus();
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || !input.validity.valid || input.value === last.day || epoch !== sessionEpoch) return;
    const day = input.value;
    if (attempt?.day !== day) attempt = {day,revision:last.revision,requestId:crypto.randomUUID()};
    save.disabled = true;
    input.disabled = true;
    try {
      await writeToStore(() => apiRequest('moveLastCall',attempt,actor));
      if (epoch !== sessionEpoch) return;
      selectedDay = day; allHistory = false; page = 0; filter = 'all';
      $('detail-dialog').close();
      await syncFromStorage();
      if (epoch === sessionEpoch) showToast('Last call moved to '+day);
    } catch (error) {
      if (epoch !== sessionEpoch) return;
      form.querySelector('[role="alert"]').textContent = error.message;
      const conflict = error.code === 'CONFLICT';
      input.disabled = conflict || ['NETWORK','STORAGE'].includes(error.code);
      save.disabled = conflict;
    }
  };
}

function editCall(day, groupIndex) {
  if (!canLog() || busy || !ready || !repo) return;
  const days = structuredClone(state.days), source = days.find(item => item.day === day);
  if (!source || (groupIndex !== -1 && !source.groups[groupIndex])) return;
  openCallEditor({source,days,groupIndex,showDialog,close:() => $('detail-dialog').close(),
    editDay:() => openHistoryEditor(day),
    save:async correction => {
      let affected;
      try {
        affected = await writeToStore(store => store.correctCall(correction));
      } catch (error) {
        if (error.code === 'CONFLICT') await syncFromStorage();
        throw error;
      }
      const dates = new Set(affected.map(row => row.day));
      state.days = [...state.days.filter(item => !dates.has(item.day)), ...affected.flatMap(row => row.summary ?? [])];
      if (!allHistory) selectedDay = correction.destinationDay;
      $('detail-dialog').close();
      renderDashboard();
      showToast(correction.revised ? 'Call updated' : 'Call removed');
    }
  });
}

function openHistoryEditor(day) {
  if (!canLog() || busy || !ready || !repo) return;
  const snapshot = structuredClone(state.days.find(item => item.day === day));
  if (!snapshot) return;
  const source = repo, epoch = sessionEpoch;
  showDialog('Edit saved outcomes', historyEditor(snapshot));
  const form = $('history-edit-form');
  form.querySelector('#add-history-group').addEventListener('click', () => {
    const index = form.querySelectorAll('[data-edit-group]').length;
    form.querySelector('#history-edit-groups').insertAdjacentHTML('beforeend',
      outcomeEditor({before:[],kept:[],added:[],washed:false,count:1},index));
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const errorBox = form.querySelector('#history-edit-error');
    const controls = [...$('detail-dialog').querySelectorAll('button,input')];
    try {
      const replacement = readHistoryEditor(form,day);
      pendingRead = null;
      setBusy(true);
      controls.forEach(control => { control.disabled = true; });
      const result = await source.editDay(snapshot,replacement);
      if (epoch !== sessionEpoch || source !== repo) return;
      state.days = state.days.map(item => item.day === day ? result : item);
      $('detail-dialog').close();
      renderDashboard();
      channel?.postMessage({userId:sessionUser.id});
      games.refresh();
      showToast('Saved history updated');
    } catch (error) {
      if (epoch !== sessionEpoch || source !== repo) return;
      errorBox.textContent = error.message || 'Could not save these changes. Try again.';
      errorBox.hidden = false;
    } finally {
      if (epoch === sessionEpoch && source === repo) {
        setBusy(false);
        controls.forEach(control => { control.disabled = false; });
      }
    }
  });
}

async function onClick(event) {
  const button = event.target.closest('button');
  if (!button || button.disabled || button.closest('#entry-panel')) return;
  if (button.dataset.view) return setView(button.dataset.view);
  if (button.dataset.metric) return showMetric(button.dataset.metric);
  if (button.dataset.filter) {
    filter = button.dataset.filter;
    page = 0;
    return renderCallLog();
  }
  switch(button.dataset.action) {
    case 'new-call': openEntry(); break;
    case 'sign-out': await signOut(); break;
    case 'confirm-sign-out': await finishSignOut(); break;
    case 'toggle-password': setPasswordVisible($('password').type==='password'); break;
    case 'edit-day': openHistoryEditor(selectedDay); break;
    case 'add-group-account': await addGroupAccount(button.dataset.day,Number(button.dataset.group)); break;
    case 'last-call-date': await changeLastCallDate(); break;
    case 'edit-call': editCall(button.dataset.day,Number(button.dataset.group)); break;
    case 'help': showHelp(); break;
    case 'close-dialog': if (!(busy && ($('correction-form') || $('log-shortcut-form')))) $('detail-dialog').close(); break;
    case 'metric-goals': $('detail-dialog').close(); setView('goals'); break;
    case 'export': exportCalls(); break;
    case 'all-history': allHistory=!allHistory; page=0; renderCallLog(); break;
    case 'today': selectedDay=dayKey(); allHistory=false; page=0; renderDashboard(); break;
    case 'previous-page': page=Math.max(0,page-1); renderCallLog(); break;
    case 'next-page': page++; renderCallLog(); break;
  }
}

/** Keep keyboard navigation inside the mobile sheet and provide the N shortcut. */
function onKeydown(event){if(!sessionUser)return;if(document.body.classList.contains('entry-open')&&!$('detail-dialog').open){if(event.key==='Escape'){event.preventDefault();closeEntry();return;}if(event.key==='Tab'){const nodes=[...$('entry-panel').querySelectorAll('button,input,select,textarea,summary')].filter(e=>!e.disabled&&e.getClientRects().length);const first=nodes[0],last=nodes.at(-1);if(event.shiftKey&&(document.activeElement===first||!$('entry-panel').contains(document.activeElement))){event.preventDefault();last?.focus();}else if(!event.shiftKey&&(document.activeElement===last||!$('entry-panel').contains(document.activeElement))){event.preventDefault();first?.focus();}}}
 if(event.key.toLowerCase()==='n'&&!document.querySelector('dialog[open]')&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&!$('detail-dialog').open&&!['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName)){event.preventDefault();openEntry();}}
/** Advance today's view at Eastern midnight, retaining explicitly selected historical days. */
function refreshDay(){const day=dayKey();if(previousDay!==day){if(selectedDay===previousDay)selectedDay=day;previousDay=day;renderDashboard();}}
/** Render dates from the report's day string without browser timezone shifts. */
function renderDate(){$('report-date').value=selectedDay;$('report-date').max=dayKey();$('today-date').textContent=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',weekday:'long',month:'long',day:'numeric',year:'numeric'}).format(new Date(selectedDay+'T12:00:00Z'));$('goals-day-label').textContent=selectedDay===dayKey()?'Today’s goals':'Daily goals';}
/** Refresh cloud data without replacing a call being edited. */
async function syncFromStorage(){
 if(!sessionUser||!repo||busy||pendingRead?.source===repo)return;
 const read={source:repo,epoch:sessionEpoch};
 pendingRead=read;
 try{
   let context;
   try {
     context = await apiRequest('teamContext',undefined,sessionUser.id);
   } catch (error) {
     // During a staged deployment the personal tracker can still read its existing state.
     if (error.code !== 'STORAGE' && error.code !== 'SETUP' && error.code !== 'VALIDATION') throw error;
     if (teamContext.role !== 'agent') throw error;
     context = {role:'agent',agents:[]};
   }
   if(pendingRead!==read || read.epoch!==sessionEpoch)return;
   applyRole(context);
   let fresh;
   if (showingTeamReport()) fresh = validateTeamReport(await apiRequest('teamReport',undefined,sessionUser.id));
   else if (watchingTeam()) fresh = selectedAgentId
     ? validateTallyState(await apiRequest('agentState',{agentId:selectedAgentId},sessionUser.id)) : emptyState();
   else fresh = await read.source.read();
   if(pendingRead!==read||read.epoch!==sessionEpoch)return;
   state=fresh;ready=true;renderDashboard();setView(requestedView || view,false);requestedView = null;
   setBusy(false);$('storage-banner').hidden=true;
   $('storage-status').textContent=watchingTeam() ? 'Viewing your team' : 'Saved to your account';

 }catch(error){
   if(pendingRead===read&&read.epoch===sessionEpoch&&error.code!=='AUTH'){
     if (watchingTeam()) { clearReport(); setBusy(false); }
     if (teamContext.role === 'admin' && view === 'admin') clearAdminReport();
     storageError(error.message||'Could not refresh your records.');
   }
 }finally{
   if(pendingRead===read)pendingRead=null;
 }
}
function authMessage(message){$('auth-error').textContent=message;$('auth-error').hidden=!message;}
const authViews = {
  login:{title:'Welcome back',submit:'Sign in'},
  signup:{title:'Request access',submit:'Submit request'},
  requestPasswordChange:{title:'Request password change',submit:'Send request'},
  requestSent:{title:'Request submitted',submit:''},
  completePasswordChange:{title:'Set a new password',submit:'Change password'}
};
function setAuthBusy(value) {
  authBusy = value;
  $('auth-view').querySelectorAll('input,button').forEach(control => {
    control.disabled = value || !!control.closest('[hidden]');
  });
  $('auth-submit').textContent = value ? 'Please wait…' : authViews[authMode].submit;
}
function setPasswordVisible(visible) {
  $('password').type = visible ? 'text' : 'password';
  const toggle = document.querySelector('[data-action="toggle-password"]');
  toggle.setAttribute('aria-pressed', String(visible));
  toggle.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
}
function renderAuth() {
  const signup = authMode === 'signup', reset = authMode === 'completePasswordChange';
  const request = authMode === 'requestPasswordChange', sent = authMode === 'requestSent';
  $('auth-title').textContent = authViews[authMode].title;
  $('auth-mode-toggle').textContent = authMode === 'login' ? 'Request an account' : 'Back to sign in';
  $('auth-request-password').hidden = authMode !== 'login';
  $('auth-enter-code').hidden = !request && !sent;
  $('auth-enter-code').className = sent ? 'auth-submit' : 'auth-recovery-link';
  $('auth-enter-code').textContent = sent ? 'Enter reset code' : 'I have a reset code';
  $('auth-username-field').hidden = sent;
  $('auth-password-field').hidden = request || sent;
  $('auth-code-field').hidden = !reset;
  $('reset-code').required = reset;
  $('auth-password-label').textContent = reset ? 'New password' : 'Password';
  $('auth-submit').hidden = sent;
  $('signup-role-field').hidden = !signup;
  $('signup-confirmation').hidden = true;
  $('password').autocomplete = signup || reset ? 'new-password' : 'current-password';
  $('password').value = '';
  $('reset-code').value = '';
  $('username-rule').hidden = !signup;
  $('password-rule').hidden = !signup && !reset;
  for (const input of [$('username'),$('password'),$('reset-code')]) {
    input.removeAttribute('aria-invalid');
    const rule = $(input.id + '-rule');
    if (rule.hidden) input.removeAttribute('aria-describedby');
    else input.setAttribute('aria-describedby',rule.id);
  }
  setPasswordVisible(false);
  authMessage('');
  setAuthBusy(authBusy);
}

function switchAuthMode(mode) {
  authMode = mode;
  renderAuth();
  (mode === 'completePasswordChange' && $('username').value.trim() ? $('reset-code') : $('username')).focus();
}

function authConfirmation(message) {
  $('signup-confirmation').textContent = message;
  $('signup-confirmation').hidden = false;
}

function invalidAuthField(id,message) {
  const input = $(id);
  input.setAttribute('aria-invalid','true');
  const rule = $(id + '-rule');
  input.setAttribute('aria-describedby',rule.hidden ? 'auth-error' : rule.id + ' auth-error');
  authMessage(message);
  input.focus();
}
/** Clear one account's data before displaying another account or the sign-in form. */
function showSignIn(message=''){
 pendingIncrements.clear();sessionEpoch++;sessionRequest++;sessionUser=null;authMode='login';ready=false;repo?.close();repo=null;busy=false;pendingRead=null;state=emptyState();closeEntry();$('detail-dialog').close();entry.reset();games.closeSession(); adminGames.clear();teamGoals.reset();applyRole({role:'agent',agents:[]});clearAdminReport();renderDashboard();$('workspace-view').hidden=true;$('auth-view').hidden=false;$('toast').hidden=true;clearTimeout(toastTimer);$('password').value='';$('auth-status').textContent='';renderAuth();setAuthBusy(false);authMessage(message);
}
async function enterWorkspace(user){
 const epoch=++sessionEpoch;
 sessionUser=user;ready=false;
 const source=await openStore(user.id);
 if(epoch!==sessionEpoch){source.close();return;}
 repo=source;
 $('session-username').textContent=user.username;$('auth-view').hidden=true;$('workspace-view').hidden=false;$('auth-status').textContent='';$('storage-status').textContent='Loading your records…';
 setBusy(false);
 await syncFromStorage();
}
async function submitAuth(event) {
  event.preventDefault();
  if (authBusy || authMode === 'requestSent') return;
  const mode = authMode, username = $('username').value, password = $('password').value;
  const code = $('reset-code').value.trim();
  authMessage('');
  if (mode === 'requestPasswordChange' || mode === 'completePasswordChange') {
    if (!username.trim()) return invalidAuthField('username','Enter your username.');
    if (mode === 'completePasswordChange' && !/^[0-9a-f]{32}$/i.test(code)) {
      return invalidAuthField('reset-code','Enter the 32-character reset code from your admin.');
    }
  }
  if (mode === 'signup' || mode === 'completePasswordChange') {
    const errors = signupRules(username,password);
    if (mode === 'signup' && errors.username) return invalidAuthField('username',errors.username);
    if (errors.password) return invalidAuthField('password',errors.password);
  }
  authenticating = true;
  sessionRequest++;
  setAuthBusy(true);
  let focusAfter;
  try {
    if (mode === 'requestPasswordChange') {
      const result = await apiRequest(mode,{username:username.trim()});
      if (!result?.ok) throw new Error('Could not confirm your request. Please try again.');
      authMode = 'requestSent';
      renderAuth();
      authConfirmation('If this username belongs to an account, an admin can approve the request and share a reset code with you.');
      focusAfter = $('auth-enter-code');
    } else if (mode === 'completePasswordChange') {
      const result = await apiRequest(mode,{username:username.trim(),code,password});
      if (!result?.ok) throw new Error('Could not confirm your password change. Please try again.');
      authMode = 'login';
      renderAuth();
      authConfirmation('Password changed. Sign in with your new password.');
      focusAfter = $('password');
    } else if (mode === 'signup') {
      const result = await apiRequest(mode,{username,password,requestedRole:$('auth-form').elements.requestedRole.value});
      if (result.status !== 'pending') throw new Error('Could not confirm your sign-up request. Refresh to check its status.');
      authMode = 'login';
      $('auth-form').elements.requestedRole.value = 'agent';
      renderAuth();
      authConfirmation('Request submitted. You can sign in after an admin approves your account.');
    } else {
      const result = await apiRequest(mode,{username,password});
      $('password').value = '';
      await enterWorkspace(result.user);
      channel?.postMessage({sessionChanged:true});
    }
  } catch (error) {
    authMessage(error.message || 'Could not complete this request. Please try again.');
  } finally {
    authenticating = false;
    setAuthBusy(false);
    focusAfter?.focus();
  }
}
async function signOut(){if(busy)return;if(entry.dirty()){showDialog('Sign out?',`<p>You have an unfinished call. Signing out discards this entry.</p><div class="dialog-actions"><button class="button secondary" data-action="close-dialog">Keep editing</button><button class="button primary" data-action="confirm-sign-out">Sign out</button></div>`);return;}await finishSignOut();}
async function finishSignOut(){authenticating=true;sessionRequest++;try{await apiRequest('logout',{});showSignIn();channel?.postMessage({sessionChanged:true});}catch(e){storageError(e.message||'Could not sign out. Try again.');}finally{authenticating=false;}}
async function checkSession(){if(authenticating)return;const epoch=sessionEpoch,request=++sessionRequest;try{const {user}=await apiRequest();if(epoch!==sessionEpoch||request!==sessionRequest)return;if(user){if(!sessionUser||user.id!==sessionUser.id){showSignIn();await enterWorkspace(user);}else await syncFromStorage();}else if(sessionUser)showSignIn('Your session ended. Sign in again.');else{$('auth-status').textContent='';setAuthBusy(false);}}catch(e){if(epoch!==sessionEpoch||request!==sessionRequest)return;if(!sessionUser){$('auth-status').textContent='';authMessage(e.message);setAuthBusy(false);}else storageError(e.message);}}
async function initialize(){renderDashboard();setBusy(false);setView(location.hash.slice(1),false);renderAuth();setAuthBusy(true);await checkSession();}

document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon));
document.addEventListener('click',event=>{onClick(event).catch(e=>storageError(e.message||'The action could not be completed.'));});
document.addEventListener('keydown',onKeydown);

$('detail-dialog').addEventListener('cancel', event => {
  if (busy && ($('history-edit-form') || $('correction-form') || $('log-shortcut-form'))) event.preventDefault();
});
$('auth-form').addEventListener('submit',submitAuth);
$('auth-form').addEventListener('input', ({target}) => {
  $('signup-confirmation').hidden = true;
  if (target.getAttribute('aria-invalid') === 'true') {
    target.removeAttribute('aria-invalid');
    const rule = $(target.id + '-rule');
    if (rule?.hidden) target.removeAttribute('aria-describedby');
    else if (rule) target.setAttribute('aria-describedby',rule.id);
    authMessage('');
  }
});
$('auth-mode-toggle').addEventListener('click',() => switchAuthMode(authMode === 'login' ? 'signup' : 'login'));
$('auth-request-password').addEventListener('click',() => switchAuthMode('requestPasswordChange'));
$('auth-enter-code').addEventListener('click',() => switchAuthMode('completePasswordChange'));
window.addEventListener('session-expired',event=>{if(event.detail?.userId===sessionUser?.id)showSignIn('Your session changed or expired. Sign in again.');});
$('report-date').addEventListener('change',event=>{const value=event.target.value;if(validDay(value)&&value<=dayKey()){selectedDay=value;allHistory=false;page=0;renderDashboard();}});
async function selectReport(agentId) {
  if (!watchingTeam()) return;
  if (agentId === null ? !teamContext.teamName : !teamContext.agents.some(agent => agent.id === agentId)) return;
  const report = view === 'calls' ? 'calls' : 'today';
  if (selectedAgentId === agentId && ready) {
    if (view !== report) setView(report);
    return;
  }
  selectedAgentId = agentId;
  markReportSelection();
  // A delayed team or member response belongs to the scope that requested it.
  pendingRead = null;
  clearReport();
  setBusy(false);
  setView(report);
  $('storage-status').textContent = showingTeamReport() ? 'Loading team report…' : 'Loading team member…';
  await syncFromStorage();
}
$('workspace-team-report').addEventListener('click',() => selectReport(null));
$('team-agent-list').addEventListener('click',event => {
  const button = event.target.closest('button[data-agent-id]');
  if (button) selectReport(button.dataset.agentId);
});
$('refresh-admin').addEventListener('click',loadAdminStats);
for (const section of ['accounts','performance','teams','games']) {
  $('admin-open-'+section).addEventListener('click',() => {
    if (section === adminSection) return;
    setAdminSection(section);
    setView('admin',false);
  });
}
$('entry-backdrop').addEventListener('click',closeEntry);
window.matchMedia('(max-width: 760px)').addEventListener('change',closeEntry);
channel?.addEventListener('message',event=>{if(event.data?.sessionChanged)checkSession();else if(event.data?.userId===sessionUser?.id)syncFromStorage();});
window.addEventListener('focus',()=>{refreshDay();checkSession();});
window.addEventListener('hashchange',()=>setView(location.hash.slice(1),false));
window.addEventListener('beforeunload',event=>{if(sessionUser && entry.dirty()){event.preventDefault();event.returnValue='';}});
setInterval(()=>{refreshDay();if(document.visibilityState==='visible')syncFromStorage();},30000);
initialize();
