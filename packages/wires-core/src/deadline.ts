/**
 * Vencimientos en días hábiles para Costa Rica.
 *
 * Convenciones:
 * - Día hábil: lunes a viernes, salvo feriado.
 * - Los feriados se identifican con claves `YYYY-MM-DD` en hora local.
 * - La granularidad es de día: se ignoran las horas de entrada y los
 *   resultados se devuelven a medianoche local.
 * - Ninguna función muta las fechas recibidas.
 */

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

/** Copia a medianoche local; nunca devuelve la misma instancia. */
function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Clave local `YYYY-MM-DD` usada por los sets de feriados. */
function toLocalKey(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isWeekend(date: Date): boolean {
  const day = date.getDay();
  return day === 0 || day === 6;
}

function isBusinessDay(date: Date, holidays?: ReadonlySet<string>): boolean {
  return !isWeekend(date) && !(holidays?.has(toLocalKey(date)) ?? false);
}

/** Suma días calendario con aritmética local (segura ante cambios de mes/año). */
function shiftDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/**
 * Suma `days` días hábiles a `start` (acepta negativos).
 *
 * No cuenta el día de partida: desde un viernes, 1 día hábil es el lunes
 * siguiente. Con 0 días se ajusta al siguiente día hábil, de modo que el
 * resultado nunca cae en fin de semana ni feriado.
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
    let adjusted = startOfDay(start);
    while (!isBusinessDay(adjusted, holidays)) {
      adjusted = shiftDays(adjusted, 1);
    }
    return adjusted;
  }
  const step = days < 0 ? -1 : 1;
  let cursor = startOfDay(start);
  let remaining = Math.abs(days);
  while (remaining > 0) {
    cursor = shiftDays(cursor, step);
    if (isBusinessDay(cursor, holidays)) {
      remaining -= 1;
    }
  }
  return cursor;
}

/**
 * Días hábiles entre dos fechas, con signo.
 *
 * Cuenta el intervalo semiabierto `(menor, mayor]`, por lo que
 * `businessDaysBetween(a, b) === -businessDaysBetween(b, a)` y el día
 * `fromExclusive` nunca se cuenta.
 */
export function businessDaysBetween(
  fromExclusive: Date,
  to: Date,
  holidays?: ReadonlySet<string>,
): number {
  const from = startOfDay(fromExclusive);
  const target = startOfDay(to);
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
  if (!forward) {
    return count === 0 ? 0 : -count;
  }
  return count;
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
 *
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
  return startOfDay(now).getTime() > startOfDay(deadline).getTime() ? -1 : 0;
}

/** Domingo de Pascua (algoritmo gregoriano anónimo), a medianoche local. */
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
  return new Date(year, month - 1, day);
}

/**
 * Feriados aproximados de Costa Rica para `year`, como claves `YYYY-MM-DD`.
 *
 * Aproximación testeable: el calendario oficial de Hacienda manda para
 * efectos fiscales, incluidos los traslados de feriados que decrete el Poder
 * Ejecutivo. Acá se usan las fechas fijas tradicionales más el Viernes Santo
 * calculado a partir de Pascua.
 */
export function getObservedHolidaysForYear(year: number): ReadonlySet<string> {
  const holidays = new Set<string>();
  for (const [month, day] of FIXED_HOLIDAYS) {
    holidays.add(toLocalKey(new Date(year, month - 1, day)));
  }
  const easter = easterSunday(year);
  holidays.add(
    toLocalKey(new Date(year, easter.getMonth(), easter.getDate() - 2)),
  ); // Viernes Santo
  return holidays;
}
