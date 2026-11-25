// Practical worksheets (clinical training logbooks), see database/migrations/023_practical_worksheets.sql.

/** The specialty / examination categories of the Clinical Scan Log, in logbook order (also the Specialty Summary rows). */
export const WORKSHEET_CATEGORIES = [
  'abdominal',
  'obstetrics',
  'gynaecology',
  'small_parts_thyroid',
  'breast',
  'vascular_doppler',
  'musculoskeletal',
  'scrotal',
  'paediatric',
  'cardiac_echo',
  'general_ultrasound',
  'other',
];

/** A student's logbook status. `not_started` (no logbook yet) is derived, never stored. */
export const LOGBOOK_STATUSES = ['draft', 'submitted', 'in_review', 'rework', 'completed'];

/** Statuses in which the student may edit the logbook, and in which a reviewer may decide on it. */
export const EDITABLE_STATUSES = ['not_started', 'draft', 'rework'];
export const REVIEWABLE_STATUSES = ['submitted', 'in_review'];

/** Entries per logbook (a guard against runaway input; a placement logbook has far fewer). */
export const MAX_ENTRIES = 1000;
