/**
 * A picked photo that could not be re-saved (security audit APP-10).
 * Re-saving the photo (downscaled, re-encoded) is what drops the place it
 * was taken and the camera details stored inside the file. A photo that
 * cannot be re-saved is refused rather than kept as it came from the
 * camera, so no upload ever carries that information. The screens say
 * "This photo can't be used. Choose another photo or take a new one."
 * (owner's wording, 2026-12-05).
 */
export class PhotoUnusableError extends Error {
  constructor() {
    super("The photo could not be re-saved, so it is not used.");
    this.name = "PhotoUnusableError";
  }
}

/** By name rather than `instanceof`, so it holds across module copies. */
export function isPhotoUnusableError(error: unknown): boolean {
  return error instanceof Error && error.name === "PhotoUnusableError";
}
