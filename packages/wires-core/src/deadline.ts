/**
 * Vencimientos en días hábiles para Costa Rica, independientes de la zona
 * horaria del host.
 *
 * Convenciones:
 * - El día civil se calcula en hora de Costa Rica (UTC-6, sin horario de verano).
 * - Día hábil: lunes a viernes, salvo feriado.
 * - Los feriados se identifican con claves `YYYY-MM-DD` del calendario civil.
 * - Las fechas de entrada son instantes; las de salida son medianoche de Costa Rica.
 */

/** Costa Rica no aplica horario de verano: offset fijo. */
const CR_OFFSET_MS = -6 * 60 * 60 * 1000;

/** Feriados fijos aproximados de Costa Rica (mes 1-based, día). */
const FIXED_HOLIDAYS: ReadonlyArray<readonly [month: number, day: number]> = [
  [1, 1], // Año Nuevo
  [4, 11], // Batalla de Rivas (Juan Santamaría)
  [5, 1], // Día Internacional del Trabajo
  [7, 25], // Anexión del Partido de Nicoya
  [8, 2], // Virgen de los Ángeles
  [8, 15], // Día de la Madre
  [9, 15], // Independencia
  [11, 2], // Día de los Difuntos
  [12, 25], // Navidad
];

/** Día civil (medianoche UTC como marcador) que corresponde a un instante en CR. */
function civilOf(instant: Date): Date {
  const shifted = new Date(instant.getTime() + CR_OFFSET_MS);
  return new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()),
  );
}

/** Medianoche de Costa Rica para un día civil. */
function instantOf(civil: Date): Date {
  return new Date(civil.getTime() - CR_OFFSET_MS);
}

/** Clave `YYYY-MM-DD` del día civil. */
function toKey(civil: Date): string {
  const year = String(civil.getUTCFullYear()).padStart(4, "0");
  const month = String(civil.getUTCMonth() + 1).padStart(2, "0");
  const day = String(civil.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isWeekend(civil: Date): boolean {
  const day = civil.getUTCDay();
  return day === 0 || day === 6;
}

function isBusinessDay(civil: Date, holidays?: ReadonlySet<string>): boolean {
  return !isWeekend(civil) && !(holidays?.has(toKey(civil)) ?? false);
}

function shiftDays(civil: Date, days: number): Date {
  return new Date(
    Date.UTC(civil.getUTCFullYear(), civil.getUTCMonth(), civil.getUTCDate() + days),
  );
}

/**
 * Suma `days` días hábiles a `start` (acepta negativos).
 * No cuenta el día de partida: desde un viernes, 1 día hábil es el lunes.
 * Con 0 días se ajusta al siguiente día hábil.
 */
export function addBusinessDays(
  start: Date,
  days: number,
  holidays?: ReadonlySet<string>,
): Date {
  if (!Number.isInteger(days)) {
    throw new RangeError(`days must be an integer, received ${String(days)}`);
  }
  if (days === 0) {
    let adjusted = civilOf(start);
    while (!isBusinessDay(adjusted, holidays)) {
      adjusted = shiftDays(adjusted, 1);
    }
    return instantOf(adjusted);
  }
  const step = days < 0 ? -1 : 1;
  let cursor = civilOf(start);
  let remaining = Math.abs(days);
  while (remaining > 0) {
    cursor = shiftDays(cursor, step);
    if (isBusinessDay(cursor, holidays)) {
      remaining -= 1;
    }
  }
  return instantOf(cursor);
}

/**
 * Días hábiles entre dos fechas, con signo.
 * Cuenta el intervalo semiabierto `(menor, mayor]`.
 */
export function businessDaysBetween(
  fromExclusive: Date,
  to: Date,
  holidays?: ReadonlySet<string>,
): number {
  const from = civilOf(fromExclusive);
  const target = civilOf(to);
  const comparison = target.getTime() - from.getTime();
  if (comparison === 0) {
    return 0;
  }
  const forward = comparison > 0;
  let cursor = forward ? from : target;
  const end = forward ? target : from;
  let count = 0;
  while (cursor.getTime() !== end.getTime()) {
    cursor = shiftDays(cursor, 1);
    if (isBusinessDay(cursor, holidays)) {
      count += 1;
    }
  }
  return forward ? count : count === 0 ? 0 : -count;
}

/** Vencimiento fiscal: 8 días hábiles después de la fecha de emisión. */
export function deadlineFor(
  fechaEmision: Date,
  holidays?: ReadonlySet<string>,
): Date {
  return addBusinessDays(fechaEmision, 8, holidays);
}

/**
 * Días hábiles restantes hasta `deadline`; negativo si ya venció.
 * Es 0 el mismo día del vencimiento y negativo desde el día siguiente.
 */
export function businessDaysRemaining(
  deadline: Date,
  now: Date,
  holidays?: ReadonlySet<string>,
): number {
  const remaining = businessDaysBetween(now, deadline, holidays);
  if (remaining !== 0) {
    return remaining;
  }
  return civilOf(now).getTime() > civilOf(deadline).getTime() ? -1 : 0;
}

/** Domingo de Pascua (algoritmo gregoriano), como día civil. */
function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

/**
 * Feriados aproximados de Costa Rica para `year`.
 * El calendario oficial de Hacienda manda para efectos fiscales.
 */
export function getObservedHolidaysForYear(year: number): ReadonlySet<string> {
  const holidays = new Set<string>();
  for (const [month, day] of FIXED_HOLIDAYS) {
    holidays.add(toKey(new Date(Date.UTC(year, month - 1, day))));
  }
  const easter = easterSunday(year);
  holidays.add(
    toKey(new Date(Date.UTC(year, easter.getUTCMonth(), easter.getUTCDate() - 2))),
  ); // Viernes Santo
  return holidays;
}
