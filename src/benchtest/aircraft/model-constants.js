// Aircraft preview: the geometric constant shared by scene-spec.js (motor positions) and quad-geometry.js (the arms that reach them). PURE.
export const ARM = 2.1; // distance of each motor from the centre along the diagonal, in scene units
export const ARM_XZ = ARM / Math.SQRT2; // each motor's |x| and |z|
