// Content of the Letters of Offer: institution details, defaults and the wording of the Conditional letter and its
// Annexure, and of the Unconditional letter. The wording follows MIATA's approved offer letter; only the student,
// programme, date and fee values change. offerLetter.pdf.js lays it out; offerLetter.service.js and the e-mail template
// use the same values.

/** The two letters an enquiry can be sent: the Conditional one (payment terms, Annexure) and the Unconditional one. */
export const OFFER_TYPES = Object.freeze(['conditional', 'unconditional']);
export const OFFER_TYPE_LABEL = Object.freeze({ conditional: 'Conditional', unconditional: 'Unconditional' });
export const isUnconditional = (letter) => letter.type === 'unconditional';

export const INSTITUTION = Object.freeze({
  name: 'MIATA – Institute of Medical Imaging',
  shortName: 'MIATA',
  subtitle: 'Institute of Medical Imaging',
  fullName: 'Medical Imaging Accredited Training Academy',
  addressLines: ['Level 3, 51 Queen St', 'Melbourne VIC 3000, Australia'],
  addressOneLine: 'Level 3, 51 Queen St, Melbourne VIC 3000',
  email: 'info@miataedu.org',
  phone: '+61 3 9629 8835',
  website: 'www.miataedu.org',
});

/** Who signs the letter (the signature image is assets/offer-letter/signature.png). */
export const SIGNATORY = Object.freeze({
  name: 'Aaron Dimminck',
  title: 'Admissions Office',
  email: 'info@miataedu.org',
  phone: '+61 468 474 480',
});

export const BANK_DETAILS = Object.freeze([
  ['Bank name', 'Commonwealth Bank of Australia'],
  ['Account name', 'Adventies Pty Ltd - Trading as MIATA'],
  ['Account number', '11159070'],
  ['BSB', '065137'],
  ['SWIFT / BIC', 'CTBAAU2S'],
]);

/** Values proposed for a new letter; the admin can change them before generating it. */
export const OFFER_DEFAULTS = Object.freeze({ depositAmount: 10000, fullPaymentDiscount: 6000 });

/** The deposit / full-payment window stated in the letter. */
export const PAYMENT_WINDOW = Object.freeze({ days: 14, words: 'fourteen' });
const WINDOW = `${PAYMENT_WINDOW.words} (${PAYMENT_WINDOW.days}) days`;

// ─── Formatting ─────────────────────────────────────────────────────────

const longDate = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** '2026-10-15' → '15 October 2026'. */
export const formatLetterDate = (isoDate) => longDate.format(new Date(`${String(isoDate).slice(0, 10)}T00:00:00Z`));

/** 36000 + 'AUD' → 'AUD 36,000'; 1250.5 → 'AUD 1,250.50'. */
export function formatAmount(currency, value) {
  const n = Number(value) || 0;
  const cents = Math.round(n * 100) % 100 !== 0;
  return `${currency} ${n.toLocaleString('en-AU', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 })}`;
}

/** The amounts every part of the letter is built from. */
export function feeFigures(letter) {
  const fee = Number(letter.tuitionFee);
  const deposit = Number(letter.depositAmount);
  const discount = Number(letter.fullPaymentDiscount) || 0;
  const money = (v) => formatAmount(letter.currency, v);
  return {
    fee,
    deposit,
    discount,
    balance: Math.round((fee - deposit) * 100) / 100,
    fullPayment: Math.round((fee - discount) * 100) / 100,
    money,
  };
}

/** Postal address lines for the letter: the address as typed (one line per row), then the country unless already last. */
export function addressLines(letter) {
  const lines = String(letter.address ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const country = letter.country?.trim();
  if (country && lines.at(-1)?.replace(/[.,]$/, '').toLowerCase() !== country.toLowerCase()) lines.push(country);
  return lines;
}

/** "… to the X programme": avoids "Programme programme" when the course title already says it. */
export const programmeName = (title) => (/\bprogram(me)?$/i.test(title.trim()) ? title.trim() : `${title.trim()} programme`);

// ─── Letter ─────────────────────────────────────────────────────────────

export const introParagraph = (letter) =>
  `${INSTITUTION.name} is pleased to extend to you a Conditional Offer of Admission to the ${programmeName(letter.courseTitle)}. ` +
  'This offer will become unconditional upon receipt of the required initial deposit set out in the Financial Conditions below.';

/** The Financial Conditions clauses: [{ title, text }]. Clauses that do not apply to the amounts are left out. */
export function financialClauses(letter) {
  const { deposit, discount, balance, fullPayment, fee, money } = feeFigures(letter);
  const clauses = [
    {
      title: `Initial Deposit: ${money(deposit)} (non-refundable)`,
      text: `The initial deposit must be paid within ${WINDOW} from the date of receiving this Offer Letter to secure your place and receive the full Unconditional Offer Letter.`,
    },
  ];
  if (balance > 0) {
    clauses.push({
      title: `Remaining Balance (Instalment Option): ${money(balance)}`,
      text:
        (discount > 0
          ? `Where the student elects to pay by instalments, the ${money(discount)} full-payment discount will not apply and the total programme fee remains ${money(fee)}. `
          : `Where the student elects to pay by instalments, the total programme fee remains ${money(fee)}. `) +
        `After payment of the initial ${money(deposit)} deposit, the remaining balance of ${money(balance)} must be paid in accordance with the payment arrangement approved by the Admissions Department. ` +
        'All programme fees must be fully paid before commencement of the hands-on training component.',
    });
  }
  if (discount > 0) {
    clauses.push({
      title: `Full Payment Discount: ${money(discount)} instant discount`,
      text:
        `If the student elects to settle the total tuition fee of ${money(fee)} in one upfront payment within ${WINDOW} from the date of receiving this Offer Letter, an instant discount of ${money(discount)} will apply. ` +
        `The total amount payable under the full-payment option will therefore be ${money(fullPayment)}. The full-payment discount is not available where fees are paid by instalments.`,
    });
  }
  return clauses;
}

export const PAYMENT_NOTES = Object.freeze([
  'Proof of payment must be emailed to the Admissions Office together with the student reference details and passport details.',
  'All payments must include applicable bank or transaction charges. Any shortfall resulting from such charges must be covered by the student.',
]);

export function unconditionalParagraph(letter) {
  const { deposit, discount, fee, fullPayment, money } = feeFigures(letter);
  let text = `Upon receipt of the initial non-refundable deposit of ${money(deposit)} within ${WINDOW} from the date of receiving this Offer Letter, MIATA will issue the full Unconditional Offer Letter confirming enrolment into the programme.`;
  if (discount > 0) {
    text +=
      ` Students who elect to settle the total tuition fee of ${money(fee)} in one upfront payment within the same ${PAYMENT_WINDOW.words} (${PAYMENT_WINDOW.days}) day period will receive an instant discount of ${money(discount)}, reducing the total amount payable to ${money(fullPayment)}.` +
      ' This discount does not apply where the programme fees are paid by instalments.';
  }
  return text;
}

export const TRAINING_DATES_PARAGRAPH =
  'Training dates will be scheduled in coordination with the Admissions Team. Once the training location is finalised, information regarding applicable visa requirements, travel, accommodation, and living expenses will be provided separately.';

export const ANNEXURE_REFERENCE_PARAGRAPHS = Object.freeze([
  'The attached Annexure – Internship, Clinical Training, Stipend, and Employment Policy forms an integral part of this Offer Letter. By accepting this Offer Letter, the student acknowledges that the Annexure has been read, understood, and accepted and agrees to comply with the terms stated therein.',
  TRAINING_DATES_PARAGRAPH,
]);

export const CLOSING_PARAGRAPHS = Object.freeze([
  'By accepting this offer, you agree to abide by the institutional rules, regulations, and policies of MIATA.',
  'We look forward to welcoming you to the programme. If you have any questions, please contact the Admissions Office.',
]);

// ─── Unconditional letter ───────────────────────────────────────────────
// The Conditional letter without its payment terms (deposit, instalments, full-payment discount, bank details), the
// "Unconditional Offer" section and the Annexure pages: the programme details, the conditions (all met), the Attached
// Annexure section and the closing.

export const unconditionalIntroParagraph = (letter) =>
  `${INSTITUTION.name} is pleased to confirm that you have received an Unconditional Offer of Admission to the ${programmeName(letter.courseTitle)}. ` +
  'The details of your programme are set out below.';

/** What the "Conditions" section of the Unconditional letter states. */
export const CONDITIONS_MET = 'All conditions are met.';

// ─── Annexure ───────────────────────────────────────────────────────────

export const ANNEXURE = Object.freeze({
  title: 'Internship, Clinical Training, Stipend, and Employment Policy',
  issuer: 'Medical Imaging Accredited Training Academy (MIATA)',
  intro:
    'This Annexure forms an integral part of the Offer Letter issued by Medical Imaging Accredited Training Academy (MIATA). By accepting the Offer Letter, the student acknowledges that they have read, understood, and agreed to the following terms and conditions.',
  // clause: [number, text, { bullets?, columns? }]
  sections: [
    {
      title: 'Eligibility for Clinical Internship',
      clauses: [
        [
          '1.1',
          'Students who successfully complete the prescribed theoretical component of the MIATA program and satisfy all academic, professional, and administrative requirements shall become eligible for a paid clinical internship at one of MIATA’s designated partner hospitals, clinics, or diagnostic imaging centres.',
        ],
        ['1.2', 'Eligibility for internship does not guarantee placement at a specific institution, city, or country.'],
      ],
    },
    {
      title: 'Allocation of Clinical Training Centres',
      clauses: [
        ['2.1', 'MIATA shall have the sole and absolute discretion to allocate students to any of its approved clinical training centres.'],
        [
          '2.2',
          'MIATA reserves the right, at any time and without prior notice, to:',
          {
            bullets: [
              'Allocate a student to any designated training centre.',
              'Transfer, interchange, rotate, or shuffle students between centres.',
              'Change clinical postings based on operational requirements, partner requests, training quality, student performance, regulatory requirements, or any other circumstance deemed necessary by MIATA.',
            ],
          },
        ],
        [
          '2.3',
          'Students agree to accept such changes as part of the training programme and shall not object to any reassignment made in the interest of maintaining high educational and clinical standards.',
        ],
      ],
    },
    {
      title: 'Clinical Rotations',
      clauses: [
        [
          '3.1',
          'MIATA aims to provide students with comprehensive exposure to all major divisions of diagnostic medical sonography, including but not limited to:',
          {
            columns: 2,
            bullets: [
              'General Ultrasound',
              'Obstetrics and Gynaecology',
              'Vascular Ultrasound',
              'Small Parts Imaging',
              'Musculoskeletal Ultrasound',
              'Paediatric Ultrasound',
              'Interventional Ultrasound',
              'Emergency Ultrasound',
              'Other specialty areas as available.',
            ],
          },
        ],
        [
          '3.2',
          'While MIATA endeavours to provide exposure to all divisions, the sequence, duration, and location of each rotation shall remain entirely at MIATA’s discretion.',
        ],
        [
          '3.3',
          'MIATA reserves the right to alter, interchange, modify, extend, reduce, or reschedule clinical postings whenever required.',
        ],
      ],
    },
    {
      title: 'Internship Stipend',
      clauses: [
        ['4.1', 'Eligible students may receive a clinical training stipend of up to AUD 2,000 per month (or equivalent local currency).'],
        [
          '4.2',
          'The amount stated above represents the maximum permissible stipend and shall not be construed as a fixed, guaranteed, or contractual payment.',
        ],
        [
          '4.3',
          'The stipend payable shall depend upon several factors, including but not limited to:',
          {
            bullets: [
              'The student’s clinical competence.',
              'Ability to independently perform ultrasound examinations.',
              'Requirement for direct supervision.',
              'Requirement for assistance by a qualified sonographer or supervisor.',
              'Productivity within the clinical environment.',
              'Complexity of examinations performed.',
              'Overall contribution during training.',
            ],
          },
        ],
        [
          '4.4',
          'Most students are expected to acquire adequate scanning skills and standard scanning protocols within approximately three (3) months of commencing clinical training. However, students who require prolonged supervision or continuous assistance may receive a reduced stipend to account for the additional supervisory resources required.',
        ],
        [
          '4.5',
          'Students demonstrating a high level of competence and participating in advanced procedures, including complex diagnostic examinations and interventional ultrasound procedures under supervision, may be eligible to receive the maximum stipend of up to AUD 2,000 (or equivalent).',
        ],
        [
          '4.6',
          'Under no circumstances shall any student claim or demand that the stipend must be AUD 2,000. The stipend remains entirely performance-based and subject to periodic review.',
        ],
      ],
    },
    {
      title: 'Employment Following Completion of Training',
      clauses: [
        [
          '5.1',
          'MIATA maintains professional relationships with healthcare organisations and employers in Malaysia, Cambodia, and other participating Asian countries and may assist eligible graduates in securing employment opportunities.',
        ],
        [
          '5.2',
          'Students who successfully obtain the ARDMS certification may be considered for employment opportunities with salary packages generally ranging between AUD 5,000 and AUD 6,000 per month (or the equivalent in local currency), subject to:',
          {
            bullets: [
              'Employer selection;',
              'Country of employment;',
              'Immigration and work permit approval;',
              'Professional registration requirements;',
              'Candidate’s clinical competency, experience, interview performance and overall suitability.',
            ],
          },
        ],
        [
          '5.3',
          'Salary packages are determined solely by the employing organisation and may vary according to local employment laws, market conditions, qualifications and experience. MIATA does not determine or guarantee salary levels.',
        ],
      ],
    },
    {
      title: 'Students Who Have Not Yet Passed the ARDMS Examination',
      clauses: [
        [
          '6.1',
          'Students who have not yet obtained ARDMS certification may also be considered for suitable employment opportunities in Malaysia, Cambodia and other participating Asian countries, subject to employer requirements and applicable regulations.',
        ],
        [
          '6.2',
          'Such employment opportunities generally offer salary packages ranging up to AUD 2,000 per month (or the equivalent in local currency), depending on the employer, country of employment, and the student’s clinical knowledge, competency and experience.',
        ],
      ],
    },
    {
      title: 'Alternative Academic Opportunities',
      clauses: [
        [
          '7.1',
          'Students who are unable to immediately obtain ARDMS certification but demonstrate excellent academic aptitude, professionalism, communication skills, and teaching ability may be considered for academic or instructional roles within MIATA’s international teaching centres, subject to organisational requirements and vacancy availability.',
        ],
        ['7.2', 'Such appointments shall be entirely at MIATA’s discretion and shall not constitute an entitlement.'],
      ],
    },
    {
      title: 'Student Responsibility',
      clauses: [
        [
          '8.1',
          'MIATA strongly encourages every student to successfully pass the ARDMS examination at the earliest available opportunity.',
        ],
        [
          '8.2',
          'Students are expected to utilise their training period to develop the highest standards of clinical competence, professionalism, patient safety, communication, and diagnostic accuracy.',
        ],
        [
          '8.3',
          'Students acknowledge that their future employment prospects depend primarily upon their own performance, professional conduct, technical competency, and commitment to excellence throughout the programme.',
        ],
      ],
    },
    {
      title: 'Final Authority',
      clauses: [
        [
          '9.1',
          'MIATA reserves the right to amend, modify, interpret, revise, or update this Annexure whenever necessary to comply with changes in educational requirements, regulatory standards, partner institution policies, operational needs, or other circumstances.',
        ],
        [
          '9.2',
          'The decision of MIATA in matters relating to internship allocation, clinical postings, stipend determination, rotations, training requirements, and associated administrative matters shall be final.',
        ],
      ],
    },
  ],
  declaration:
    'I hereby acknowledge that I have read and understood the terms and conditions contained in this Annexure. I understand that internship allocation, stipend, clinical rotations, and future employment opportunities are governed by the policies outlined above and agree to abide by all MIATA regulations.',
});
