// Only disposable PR bundles opt out. Development, release and local builds keep the maps.
const verifyOnly = process.env.LOBSTERAI_CI_VERIFY === '1';

export const buildDiagnostics = {
  sourcemap: !verifyOnly,
  reportCompressedSize: !verifyOnly,
};
