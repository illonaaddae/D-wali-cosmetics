export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export const LIMITS = {
  name: 100,
  email: 254,
  title: 150,
  review: 2000,
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class ValidationError extends Error {}

const requireString = (value, field) => {
  if (typeof value !== "string") {
    throw new ValidationError(`${field} is required`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ValidationError(`${field} is required`);
  }
  if (trimmed.length > LIMITS[field]) {
    throw new ValidationError(
      `${field} must be at most ${LIMITS[field]} characters`
    );
  }
  return trimmed;
};

export const validateReview = (input) => {
  if (!input || typeof input !== "object") {
    throw new ValidationError("Invalid request body");
  }

  const email = requireString(input.email, "email");
  if (!EMAIL_PATTERN.test(email)) {
    throw new ValidationError("email is invalid");
  }

  const rating = input.rating;
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new ValidationError("rating must be an integer from 1 to 5");
  }

  return {
    name: requireString(input.name, "name"),
    email,
    rating,
    title: requireString(input.title, "title"),
    review: requireString(input.review, "review"),
  };
};

// Identify the image by its content, never by the client-supplied type or name.
export const detectImageType = (buffer) => {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpg";
  }
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buffer.length >= png.length && png.every((byte, i) => buffer[i] === byte)) {
    return "png";
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "webp";
  }
  return null;
};

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export const decodeImage = (image) => {
  if (image === undefined || image === null || image === "") {
    return null;
  }
  if (typeof image !== "string" || image.length % 4 !== 0 || !BASE64_PATTERN.test(image)) {
    throw new ValidationError("image must be base64 encoded");
  }
  // Reject oversized payloads before decoding them.
  if ((image.length / 4) * 3 > MAX_IMAGE_BYTES + 2) {
    throw new ValidationError("image must be 5MB or smaller");
  }
  const buffer = Buffer.from(image, "base64");
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    throw new ValidationError("image must be 5MB or smaller");
  }
  const extension = detectImageType(buffer);
  if (!extension) {
    throw new ValidationError("image must be a JPG, PNG or WebP file");
  }
  return { buffer, extension };
};

export const toPublicReview = (doc) => ({
  $id: doc.$id,
  name: typeof doc.name === "string" ? doc.name : "",
  rating: Number.isInteger(doc.rating) ? doc.rating : 0,
  title: typeof doc.title === "string" ? doc.title : "",
  review: typeof doc.review === "string" ? doc.review : "",
  imageId: typeof doc.imageId === "string" ? doc.imageId : "",
  createdAt: typeof doc.createdAt === "string" ? doc.createdAt : doc.$createdAt,
});
