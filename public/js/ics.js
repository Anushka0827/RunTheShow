/** Build an RFC 5545 calendar of the run of show using floating local times (no time zone is guessed). */
const pad = (n) => String(n).padStart(2, '0');

function stamp(dateISO, minutes) {
  const [y, m, d] = dateISO.split('-').map(Number);
  const base = new Date(Date.UTC(y, m - 1, d, 0, minutes));
  return `${base.getUTCFullYear()}${pad(base.getUTCMonth() + 1)}${pad(base.getUTCDate())}T${pad(base.getUTCHours())}${pad(base.getUTCMinutes())}00`;
}

const escapeText = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

export function buildICS(result, now = new Date()) {
  const created = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
  const resources = result.resources ?? [];
  const cateringCard = resources.find((r) => r.kind === 'catering');
  const equipCard = resources.find((r) => r.kind === 'equipment');
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Run of Show//EN', 'CALSCALE:GREGORIAN'];
  for (const b of result.schedule.blocks) {
    const start = result.schedule.startMin + b.offset;
    const parts = [];
    if (b.note) parts.push(b.note);
    if ((b.kind === 'setup' || b.key === 'setup') && equipCard?.summary) parts.push(`Resources: ${equipCard.summary}`);
    if ((b.kind === 'meal' || b.key === 'meal') && cateringCard?.summary) parts.push(`Catering: ${cateringCard.summary}`);
    const desc = parts.join(' | ');
    out.push(
      'BEGIN:VEVENT',
      `UID:${b.key}-${result.input.date}@run-of-show`,
      `DTSTAMP:${created}`,
      `DTSTART:${stamp(result.input.date, start)}`,
      `DTEND:${stamp(result.input.date, start + b.dur)}`,
      `SUMMARY:${escapeText(`${result.context.label}: ${b.title}`)}`,
      ...(desc ? [`DESCRIPTION:${escapeText(desc)}`] : []),
      'END:VEVENT',
    );
  }
  out.push('END:VCALENDAR');
  return `${out.join('\r\n')}\r\n`;
}
