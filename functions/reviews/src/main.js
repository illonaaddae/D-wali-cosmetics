import { Client, Databases, Storage, ID, Query, Permission, Role } from "node-appwrite";
import { InputFile } from "node-appwrite/file";
import {
  ValidationError,
  validateReview,
  decodeImage,
  toPublicReview,
} from "./validation.js";

const DATABASE_ID = process.env.DATABASE_ID || "dwali-db";
const REVIEWS_COLLECTION_ID = process.env.REVIEWS_COLLECTION_ID || "reviews";
const REVIEW_EMAILS_COLLECTION_ID =
  process.env.REVIEW_EMAILS_COLLECTION_ID || "review-emails";
const STORAGE_BUCKET_ID = process.env.STORAGE_BUCKET_ID || "review-images";
const LIST_LIMIT = 20;
const SYNC_CONCURRENCY = 10;

const createServices = (req) => {
  const client = new Client()
    .setEndpoint(process.env.APPWRITE_FUNCTION_API_ENDPOINT)
    .setProject(process.env.APPWRITE_FUNCTION_PROJECT_ID)
    .setKey(process.env.APPWRITE_API_KEY || req.headers["x-appwrite-key"] || "");
  return { databases: new Databases(client), storage: new Storage(client) };
};

const parseBody = (req) => {
  if (req.bodyJson && typeof req.bodyJson === "object") {
    return req.bodyJson;
  }
  try {
    return JSON.parse(req.bodyText || req.body || "");
  } catch {
    throw new ValidationError("Invalid request body");
  }
};

const listApproved = async ({ databases }) => {
  const { documents } = await databases.listDocuments({
    databaseId: DATABASE_ID,
    collectionId: REVIEWS_COLLECTION_ID,
    queries: [
      Query.equal("approved", true),
      Query.orderDesc("createdAt"),
      Query.limit(LIST_LIMIT),
    ],
  });
  return documents.map(toPublicReview);
};

const submitReview = async ({ databases, storage }, body) => {
  const review = validateReview(body);
  const image = decodeImage(body.image);

  let imageId = "";
  if (image) {
    const file = await storage.createFile({
      bucketId: STORAGE_BUCKET_ID,
      fileId: ID.unique(),
      file: InputFile.fromBuffer(image.buffer, `review.${image.extension}`),
      permissions: [],
    });
    imageId = file.$id;
  }

  let reviewDoc;
  try {
    reviewDoc = await databases.createDocument({
      databaseId: DATABASE_ID,
      collectionId: REVIEWS_COLLECTION_ID,
      documentId: ID.unique(),
      data: {
        name: review.name,
        rating: review.rating,
        title: review.title,
        review: review.review,
        imageId,
        approved: false,
        createdAt: new Date().toISOString(),
      },
      permissions: [],
    });

    await databases.createDocument({
      databaseId: DATABASE_ID,
      collectionId: REVIEW_EMAILS_COLLECTION_ID,
      documentId: reviewDoc.$id,
      data: { reviewId: reviewDoc.$id, email: review.email },
      permissions: [],
    });
  } catch (err) {
    if (reviewDoc) {
      await databases
        .deleteDocument({
          databaseId: DATABASE_ID,
          collectionId: REVIEWS_COLLECTION_ID,
          documentId: reviewDoc.$id,
        })
        .catch(() => {});
    }
    if (imageId) {
      await storage.deleteFile({ bucketId: STORAGE_BUCKET_ID, fileId: imageId }).catch(() => {});
    }
    throw err;
  }

  return { $id: reviewDoc.$id, status: "pending" };
};

const imagePermissions = (doc) => (doc.approved === true ? [Permission.read(Role.any())] : []);

const getReview = (databases, documentId) =>
  databases.getDocument({
    databaseId: DATABASE_ID,
    collectionId: REVIEWS_COLLECTION_ID,
    documentId,
  });

// Triggered by review update events: only approved reviews get a public photo.
// The review is re-read from the database so a forged event body cannot unlock a file,
// and re-checked after the write so a concurrent (un)approval cannot leave a stale grant.
const syncImageVisibility = async ({ databases, storage }, body) => {
  if (!body || typeof body.$id !== "string") {
    return { synced: false };
  }
  let doc = await getReview(databases, body.$id);
  if (typeof doc.imageId !== "string" || !doc.imageId) {
    return { synced: false };
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const approved = doc.approved === true;
    await storage.updateFile({
      bucketId: STORAGE_BUCKET_ID,
      fileId: doc.imageId,
      permissions: imagePermissions(doc),
    });
    doc = await getReview(databases, body.$id);
    if ((doc.approved === true) === approved) {
      return { synced: true };
    }
  }
  await storage.updateFile({ bucketId: STORAGE_BUCKET_ID, fileId: doc.imageId, permissions: [] });
  return { synced: false };
};

// Scheduled run: make every photo match its review's approval state, which also
// backfills photos uploaded before photos were private by default.
const reconcileImageVisibility = async (services) => {
  const { databases } = services;
  let synced = 0;
  let cursor;
  for (;;) {
    const queries = [Query.notEqual("imageId", ""), Query.orderAsc("$id"), Query.limit(100)];
    if (cursor) queries.push(Query.cursorAfter(cursor));
    const { documents } = await databases.listDocuments({
      databaseId: DATABASE_ID,
      collectionId: REVIEWS_COLLECTION_ID,
      queries,
    });
    // Sync from a fresh read of each review so a moderation change made during
    // the scan is not overwritten by the listed snapshot.
    for (let i = 0; i < documents.length; i += SYNC_CONCURRENCY) {
      await Promise.all(
        documents.slice(i, i + SYNC_CONCURRENCY).map((doc) =>
          syncImageVisibility(services, doc)
            .then((result) => result.synced && synced++)
            .catch(() => {})
        )
      );
    }
    if (documents.length < 100) break;
    cursor = documents[documents.length - 1].$id;
  }
  return { synced };
};

export default async ({ req, res, error }) => {
  try {
    const services = createServices(req);

    if (req.headers["x-appwrite-trigger"] === "schedule") {
      return res.json(await reconcileImageVisibility(services));
    }

    if (req.headers["x-appwrite-trigger"] === "event") {
      return res.json(await syncImageVisibility(services, parseBody(req)));
    }

    if (req.method === "GET") {
      return res.json({ reviews: await listApproved(services) });
    }

    if (req.method === "POST") {
      return res.json(await submitReview(services, parseBody(req)), 201);
    }

    return res.json({ error: "Method not allowed" }, 405);
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.json({ error: err.message }, 400);
    }
    error(`reviews function failed: ${err.message}`);
    return res.json({ error: "Internal error" }, 500);
  }
};
