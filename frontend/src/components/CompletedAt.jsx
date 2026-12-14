// KAN-71: when a route was last completed, shown with its "Completed" status (and to sorters as "Last completed").
// routes.completed_at is kept when the route is restarted, so it is always the last completion. Helsinki time.
const FMT = new Intl.DateTimeFormat('en-GB', { timeZone:'Europe/Helsinki', weekday:'short', day:'numeric', month:'numeric', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });

// "Thu 11.12. 21:40"
export const completedLabel = t => {
  const p = Object.fromEntries(FMT.formatToParts(new Date(t)).map(x => [x.type, x.value]));
  return `${p.weekday} ${Number(p.day)}.${Number(p.month)}. ${p.hour}:${p.minute}`;
};

// The date under a route's status badge, only when the route is completed. label: e.g. "Last completed: " for sorters.
export default function CompletedAt({ route, always = false, label = '', style }) {
  if (!route?.completed_at || (!always && route.status !== 'completed')) return null;
  return (
    <span data-testid="completed-at" style={{ fontSize:11, color:'var(--mut)', whiteSpace:'nowrap', ...style }}>
      {label}{completedLabel(route.completed_at)}
    </span>
  );
}

// a status badge with the completed date under it
export const WithCompletedAt = ({ route, children }) => (
  <div style={{ display:'flex', flexDirection:'column', alignItems:'flex-end', gap:4, flexShrink:0 }}>
    {children}
    <CompletedAt route={route} />
  </div>
);
