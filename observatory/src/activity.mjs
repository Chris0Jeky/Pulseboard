/** Every public site's aggregate counts in one read, for the Desk's Overview and Releases pages. The per-site detail stays in statistics.mjs. */
import { projects as registry } from './projects.mjs';
import { WINDOWS } from './portfolio.mjs';
import { foldReleaseRows } from './release-label.mjs';
import { buildSignals } from '../public/desk-model.mjs';
import { activityReading } from '../public/desk-usage.mjs';

/** `versions: true` adds each site's versions with their browser errors (the SDK's js.error, which no count carries). It is
 *  asked for by name so a Desk tab opened before it existed keeps the shape it checks. `errors` is null where the collector
 *  takes no product events: not measured, never zero. */
export async function readActivity(db, { days = 7, now = Date.now(), admittedProjects = [], errorProjects = [], versions = false, projects = registry } = {}) {
  if (!WINDOWS.includes(days) || !Number.isSafeInteger(now) || now < days * 86400000) throw new RangeError('Unsupported window');
  const ids = Object.keys(projects).filter(id => projects[id].origin), admitted = new Set(admittedProjects);
  const endDay = new Date(now).toISOString().slice(0, 10), startDay = new Date(now - (days - 1) * 86400000).toISOString().slice(0, 10);
  // Naming the projects lets SQLite seek (project, day) in the primary key instead of scanning every retained day.
  const read = (table, columns, groups, also = '') => db.prepare(`SELECT ${columns} FROM ${table}
    WHERE project IN (${ids.map(() => '?').join(',')}) AND day>=? AND day<=?${also} GROUP BY ${groups} ORDER BY ${groups}`).bind(...ids, startDay, endDay);
  const span = 'project,release,MIN(day) AS firstDay,MAX(day) AS lastDay';
  const [rows, counted = [], failed = []] = (await db.batch([read('statistics', 'project,day,event,SUM(n) AS n', 'project,day,event'),
    ...(versions ? [read('statistics', `${span},SUM(n) AS n,SUM(CASE WHEN event='page.view' THEN n ELSE 0 END) AS views`, 'project,release'),
      read('product_events', `${span},COUNT(*) AS errors`, 'project,release', " AND name='js.error'")] : [])])).map(result => result.results);
  return { schema: 'pulseboard.activity/1', generatedAt: now, window: { startDay, endDay, days, timezone: 'UTC', partialToday: true },
    projects: ids.map(id => {
      const own = rows.filter(row => row.project === id), sum = xs => xs.reduce((n, row) => n + Number(row.n), 0);
      return { id, admitted: admitted.has(id),
        events: [...new Set(own.map(row => row.event))].sort().map(event => ({ event, n: sum(own.filter(row => row.event === event)) })),
        daily: [...new Set(own.map(row => row.day))].map(day => { const on = own.filter(row => row.day === day);
          return { day, n: sum(on), views: sum(on.filter(row => row.event === 'page.view')) }; }),
        ...(versions ? { versions: versionRows(counted.filter(row => row.project === id), failed.filter(row => row.project === id), errorProjects.includes(id)) } : {}) };
    }) };
}

/** A version can send errors without a count (the visitor turned counts off), so either source can bring a row. */
function versionRows(counted, failed, admitted) {
  const measured = admitted || failed.length > 0;
  const merge = rows => { const total = key => rows.reduce((n, row) => n + Number(row[key] ?? 0), 0), days = rows.flatMap(row => [row.firstDay, row.lastDay]).sort();
    return { firstDay: days[0], lastDay: days.at(-1), n: total('n'), views: total('views'), errors: measured ? total('errors') : null }; };
  const all = [...counted, ...failed];
  return foldReleaseRows([...new Set(all.map(row => row.release))].sort().map(release => ({ release, ...merge(all.filter(row => row.release === release)) })),
    row => row.n + row.errors, merge);
}

/** The summary plus what the Desk would say: its warnings and critical alerts, and page views per site.
 *  `views` is null when no counts are taken or kept for a site, so an unread count never looks like zero visits. */
export function withDeskReading(summary, portfolio, activity) {
  return { ...summary,
    attention: buildSignals(portfolio, portfolio.generatedAt).filter(signal => signal.severity !== 'note')
      .map(({ project, label, rule, severity, title, detail, next }) => ({ project, label, rule, severity, title, detail, next })),
    projects: summary.projects.map(project => {
      const reading = activityReading(activity, project.id);
      return { ...project, views: reading?.pageViews ?? null, lastCounted: reading?.lastDay ?? null };
    }) };
}
