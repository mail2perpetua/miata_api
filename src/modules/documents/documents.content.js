import { INSTITUTION } from '../enquiries/offerLetter.content.js';

// Wording of the student documents: the Professional Certificate of Course Completion, the academic transcript (mark
// sheet) and the clinical supervision log book.
//
// The academy's name, description and disclaimer are MIATA's own published copy (miata_web/src/website/content/
// academy.js: ACADEMY_NAME, ABOUT, APPROACH, CERTIFICATION, DISCLAIMER). The disclaimer is legal wording: change it only
// with MIATA's approval, and keep it in step with the website. MIATA's official name is "Medical Imaging Training
// Academy"; its documents make no claim of accreditation, degree-awarding powers or university status.

export const ISSUER = Object.freeze({
  name: 'MIATA – Medical Imaging Training Academy',
  shortName: 'MIATA',
  fullName: 'Medical Imaging Training Academy',
  addressLines: INSTITUTION.addressLines,
  addressOneLine: INSTITUTION.addressOneLine,
  email: INSTITUTION.email,
  phone: INSTITUTION.phone,
  website: INSTITUTION.website,
});

/**
 * Who signs certificates and transcripts. MIATA must name its real authorised signatories here: `name` and `title` are
 * printed under the signature line, and `signature` (optional) is an image file in assets/documents/ placed above it.
 * With no name, the block reads "Authorised Signatory" for a wet-ink signature.
 */
export const SIGNATORIES = Object.freeze([{ name: null, title: 'Authorised Signatory', signature: null }]);

export const CERTIFICATE = Object.freeze({
  title: 'Professional Certificate',
  subtitle: 'of Course Completion',
  // MIATA's description of its certificate (CERTIFICATION.intro).
  statement:
    'MIATA certifies that the student named below has successfully completed the training requirements prescribed by MIATA ' +
    'for the course stated, comprising its academic modules, assessments and required practical training components, ' +
    'and accordingly awards the',
  // DISCLAIMER.blocks[0], MIATA's wording.
  notice:
    'The courses, training programs and Professional Certificates of Course Completion offered by MIATA are issued independently ' +
    'by MIATA. They do not constitute professional registration, statutory accreditation, an ARDMS credential, HCPC registration, ' +
    'SoR accreditation, an ASMIRT-approved qualification or an automatic grant of eligibility to practise as a sonographer or other ' +
    'healthcare professional in any country.',
});

export const TRANSCRIPT = Object.freeze({
  title: 'Academic Transcript',
  subtitle: 'Record of Learning and Achievement',
  interim: 'Interim transcript — issued while study is in progress. Results may change until the course is completed.',
  resultKey: [
    ['Pass', 'Grades A–D'],
    ['Fail', 'Grades E–F'],
    ['Attempt', '1 = first attempt; 2 or more = resit'],
    ['—', 'Not yet graded'],
  ],
  // The description page: MIATA's published copy (ABOUT, APPROACH, CERTIFICATION, DISCLAIMER), except the paragraph on the
  // grading scale ("Each module of a course is graded …"), which is new wording for MIATA to confirm.
  description: [
    {
      heading: 'About MIATA',
      paragraphs: [
        'MIATA (Medical Imaging Training Academy) is an international professional training academy operating from Melbourne, Australia, specialising in comprehensive, structured and practical ultrasound (sonography) education.',
        'Our objective is to provide aspiring ultrasound professionals with structured education, supervised practical exposure and the technical competencies necessary to develop their skills in diagnostic medical sonography.',
      ],
    },
    {
      heading: 'Training and Assessment',
      paragraphs: [
        'At MIATA, we believe that ultrasound education requires more than theoretical knowledge. It demands comprehensive anatomical understanding, image interpretation, scanning techniques, clinical correlation and practical experience.',
        'Our programs are delivered through a combination of online learning, practical workshops and hands-on training at our associated training facilities and institutional partners.',
        'Each module of a course is graded on its latest attempt using the scale on this transcript: grades A to D are a pass, E and F a fail. A module failed at one attempt may be retaken; every attempt is recorded. Practical training is recorded separately in the student’s Clinical Supervision Log Book.',
      ],
    },
    {
      heading: 'Certification',
      paragraphs: [
        'MIATA provides a Professional Certificate of Course Completion upon successful completion of the prescribed academic modules, assessments and required practical training components.',
        'Our certification confirms that students have successfully completed the training requirements prescribed by MIATA.',
      ],
    },
    {
      heading: 'Important Disclaimer',
      paragraphs: [
        'MIATA is an independent international professional ultrasound training academy operating from Melbourne, Australia.',
        'The courses, training programs and Professional Certificates of Course Completion offered by MIATA are issued independently by MIATA. They do not constitute professional registration, statutory accreditation, an ARDMS credential, HCPC registration, SoR accreditation, an ASMIRT-approved qualification or an automatic grant of eligibility to practise as a sonographer or other healthcare professional in any country.',
        'Although our training curriculum and practical teaching frameworks are developed with reference to relevant professional guidelines, protocols and educational requirements of ARDMS, HCPC, SoR and ASMIRT, MIATA is not claiming formal accreditation, endorsement or approval by these organisations.',
        'The completion of a MIATA course does not guarantee recognition, validation, registration, examination eligibility, credential award, employment or a positive skills assessment by any of these organisations or any other professional or regulatory body.',
      ],
    },
  ],
});

export const LOGBOOK = Object.freeze({
  title: 'Clinical Supervision Log Book',
  subtitle: 'Clinical Scan Log and Specialty Summary',
  intro:
    'This log book records the student’s supervised clinical ultrasound training as entered in the MIATA learning system. ' +
    'An entry marked Verified has been signed in the system by the reviewer named; the sign-off records the totals verified at that time.',
  statusLabels: {
    draft: 'Draft — not yet submitted',
    submitted: 'Submitted — awaiting review',
    in_review: 'In review',
    rework: 'Returned for rework',
    completed: 'Signed off',
  },
});

/** Specialty / examination categories of the Clinical Scan Log (worksheets.constants.js), as printed. */
export const CATEGORY_LABELS = Object.freeze({
  abdominal: 'Abdominal',
  obstetrics: 'Obstetrics',
  gynaecology: 'Gynaecology',
  small_parts_thyroid: 'Small parts / Thyroid',
  breast: 'Breast',
  vascular_doppler: 'Vascular / Doppler',
  musculoskeletal: 'Musculoskeletal',
  scrotal: 'Scrotal',
  paediatric: 'Paediatric',
  cardiac_echo: 'Cardiac / Echo',
  general_ultrasound: 'General ultrasound',
  other: 'Other',
});
