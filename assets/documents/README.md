# Signature images for student documents

Put the signature image (PNG, transparent background, about 600 × 200 px) of each authorised signatory here and name the
file in `SIGNATORIES` in `src/modules/documents/documents.content.js`, e.g.

```js
export const SIGNATORIES = Object.freeze([{ name: 'Full Name', title: 'Principal', signature: 'principal.png' }]);
```

The certificate and the transcript print each signatory's signature above a line with their name and title. Only add the
signatures of people who have authorised MIATA to print them on its certificates.
