/** Every public site's aggregate counts in one read, for the Desk's Overview. The per-site detail stays in statistics.mjs. */
import { projects as registry } from './projects.mjs';
import { WINDOWS } from './portfolio.mjs';

export async function readActivity(db, { days = 7, now = Date.now(), admittedProjects = [], projects = registry } = {}) {
  if (!WINDOWS.includes(days) || !Number.isSafeInteger(now) || now < days * 86400000) throw new RangeError('Unsupported window');
  const ids = Object.keys(projects).filter(id => projects[id].origin), admitted = new Set(admittedProjects);
  const endDay = new Date(now).toISOString().slice(0, 10), startDay = new Date(now - (days - 1) * 86400000).toISOString().slice(0, 10);
  // Naming the projects lets SQLite seek (project, day) in the primary key instead of scanning every retained day.
  const rows = (await db.prepare(`SELECT project,day,event,SUM(n) AS n FROM statistics
    WHERE project IN (${ids.map(() => '?').join(',')}) AND day>=? AND day<=? GROUP BY project,day,event ORDER BY project,day,event`)
    .bind(...ids, startDay, endDay).all()).results;
  return { schema: 'pulseboard.activity/1', generatedAt: now, window: { startDay, endDay, days, timezone: 'UTC', partialToday: true },
    projects: ids.map(id => {
      const own = rows.filter(row => row.project === id), sum = xs => xs.reduce((n, row) => n + Number(row.n), 0);
      return { id, admitted: admitted.has(id),
        events: [...new Set(own.map(row => row.event))].sort().map(event => ({ event, n: sum(own.filter(row => row.event === event)) })),
        daily: [...new Set(own.map(row => row.day))].map(day => { const on = own.filter(row => row.day === day);
          return { day, n: sum(on), views: sum(on.filter(row => row.event === 'page.view')) }; }) };
    }) };
}
