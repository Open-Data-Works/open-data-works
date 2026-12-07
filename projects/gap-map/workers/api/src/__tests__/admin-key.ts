import { sha256Hex, MIN_KEY_LENGTH } from "../middleware/admin-auth.js";

/** A test admin key and the hash that enrols it: /admin/* accepts only listed hashes. */
export const TEST_ADMIN_KEY = "test-admin-key-".padEnd(MIN_KEY_LENGTH, "k");
export const TEST_ADMIN_KEY_SHA256 = await sha256Hex(TEST_ADMIN_KEY);
