import { Client, Databases, Functions, ExecutionMethod, ID } from "appwrite";

// Appwrite Configuration
const client = new Client();

client
  .setEndpoint("https://cloud.appwrite.io/v1")
  .setProject("6958431a0019cea078d0"); // D-Wali Cosmetics Project ID

export const databases = new Databases(client);
export const functions = new Functions(client);

// Database and Collection IDs
export const DATABASE_ID = "dwali-db";
export const REVIEWS_COLLECTION_ID = "reviews";
export const CONTACTS_COLLECTION_ID = "contacts";
export const STORAGE_BUCKET_ID = "review-images";
export const REVIEWS_FUNCTION_ID = "reviews";

// Helper function to generate unique IDs
export const generateId = () => ID.unique();

const readFileAsBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

const executeReviewsFunction = async (method, body) => {
  const execution = await functions.createExecution({
    functionId: REVIEWS_FUNCTION_ID,
    body: body ? JSON.stringify(body) : undefined,
    async: false,
    xpath: "/",
    method,
    headers: { "content-type": "application/json" },
  });
  let data = {};
  try {
    data = JSON.parse(execution.responseBody || "{}");
  } catch {
    data = {};
  }
  if (execution.responseStatusCode >= 400) {
    throw new Error(data.error || "Review request failed");
  }
  return data;
};

// Reviews API: all review reads and writes go through the reviews Appwrite
// Function, which validates input, keeps emails private and enforces moderation.
export const reviewsApi = {
  // Submit a review (and optional image) for moderation
  submit: async ({ name, email, rating, title, review, imageFile }) => {
    try {
      const image = imageFile ? await readFileAsBase64(imageFile) : undefined;
      return await executeReviewsFunction(ExecutionMethod.POST, {
        name,
        email,
        rating,
        title,
        review,
        image,
      });
    } catch (error) {
      console.error("Error submitting review:", error);
      throw error;
    }
  },

  // Get approved reviews (public fields only)
  getApproved: async () => {
    try {
      const data = await executeReviewsFunction(ExecutionMethod.GET);
      return Array.isArray(data.reviews) ? data.reviews : [];
    } catch (error) {
      console.error("Error fetching reviews:", error);
      throw error;
    }
  },

  // Get image URL from file ID
  getImageUrl: (fileId) => {
    if (!fileId) return null;
    return `https://cloud.appwrite.io/v1/storage/buckets/${STORAGE_BUCKET_ID}/files/${fileId}/preview?project=6958431a0019cea078d0&width=150&height=150`;
  },
};

// Contacts API
export const contactsApi = {
  // Create a new contact submission
  create: async (contactData) => {
    try {
      const response = await databases.createDocument(
        DATABASE_ID,
        CONTACTS_COLLECTION_ID,
        generateId(),
        {
          name: contactData.name,
          email: contactData.email,
          company: contactData.company || "",
          quantity: contactData.quantity || "",
          message: contactData.message,
          status: "new",
          createdAt: new Date().toISOString(),
        }
      );
      return response;
    } catch (error) {
      console.error("Error creating contact:", error);
      throw error;
    }
  },
};

export default client;
