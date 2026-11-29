// The grade scale of module results (migration 024): A–D pass, E–F fail. Printed as the key of the transcript.
export const GRADES = Object.freeze([
  { grade: 'A', label: 'Excellent', result: 'pass' },
  { grade: 'B', label: 'Very good', result: 'pass' },
  { grade: 'C', label: 'Good', result: 'pass' },
  { grade: 'D', label: 'Satisfactory', result: 'pass' },
  { grade: 'E', label: 'Borderline fail', result: 'fail' },
  { grade: 'F', label: 'Fail', result: 'fail' },
]);

export const GRADE_LETTERS = GRADES.map((g) => g.grade);
export const gradeLabel = (grade) => GRADES.find((g) => g.grade === grade)?.label ?? null;
