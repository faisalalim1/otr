/**
 * CSV for staff exports. Two rules beyond quoting:
 *  - a cell that a spreadsheet would run as a formula (= + - @, tab, CR) is prefixed with an
 *    apostrophe, because exports contain text typed by customers;
 *  - dates are written as ISO-8601 so they sort and parse the same everywhere.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  // A byte-order mark makes Excel read the file as UTF-8 (names, the rupee sign).
  return `﻿${[headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
