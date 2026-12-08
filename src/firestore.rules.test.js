import { readFileSync } from "node:fs";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
} from "firebase/firestore";
import { afterAll, afterEach, beforeAll, describe, it } from "vitest";

const emulatorAddress = process.env.FIRESTORE_EMULATOR_HOST;
const rulesTestsRequested = process.env.RUN_FIRESTORE_RULE_TESTS === "1";

if (rulesTestsRequested && !emulatorAddress) {
  throw new Error("FIRESTORE_EMULATOR_HOST is required for npm run test:rules");
}

const describeWithEmulator = rulesTestsRequested ? describe : describe.skip;
let testEnvironment;

describeWithEmulator("DocuAlign Firestore rules", () => {
  beforeAll(async () => {
    const [host, port] = emulatorAddress.split(":");
    testEnvironment = await initializeTestEnvironment({
      projectId: "demo-docualign",
      firestore: {
        host,
        port: Number(port),
        rules: readFileSync("firestore.rules", "utf8"),
      },
    });
  });

  afterEach(async () => {
    await testEnvironment.clearFirestore();
  });

  afterAll(async () => {
    await testEnvironment.cleanup();
  });

  it("allows an approved verified CubeSync user full report CRUD access", async () => {
    const context = testEnvironment.authenticatedContext("approved-user", {
      email: "ken@rakmat.com.sg",
      email_verified: true,
    });
    const report = doc(context.firestore(), "docuAlignReports", "report-1");

    await assertSucceeds(setDoc(report, { status: "draft" }));
    await assertSucceeds(getDoc(report));
    await assertSucceeds(updateDoc(report, { status: "complete" }));
    await assertSucceeds(deleteDoc(report));
  });

  it("grants access to emails newly added to the shared CubeSync allowlist", async () => {
    const context = testEnvironment.authenticatedContext("new-staff", {
      email: "webwizardssg@gmail.com",
      email_verified: true,
    });
    const report = doc(context.firestore(), "docuAlignReports", "report-new");

    await assertSucceeds(setDoc(report, { status: "draft" }));
    await assertSucceeds(getDoc(report));
  });

  it("grants DocuAlign access to a verified super-admin on the CubeSync allowlist", async () => {
    const context = testEnvironment.authenticatedContext("super-admin", {
      email: "woonzile8888@gmail.com",
      email_verified: true,
    });
    const report = doc(context.firestore(), "docuAlignReports", "access-probe");

    await assertSucceeds(getDoc(report));
    await assertSucceeds(setDoc(report, { status: "draft" }));
  });

  it("denies an authenticated user outside the CubeSync allowlist", async () => {
    const context = testEnvironment.authenticatedContext("outside-user", {
      email: "outside@example.com",
      email_verified: true,
    });
    const report = doc(context.firestore(), "docuAlignReports", "report-2");

    await assertFails(setDoc(report, { status: "draft" }));
    await assertFails(getDoc(report));
  });

  it("denies an unverified allowlisted email", async () => {
    const context = testEnvironment.authenticatedContext("unverified-user", {
      email: "ken@rakmat.com.sg",
      email_verified: false,
    });
    const report = doc(context.firestore(), "docuAlignReports", "report-3");

    await assertFails(setDoc(report, { status: "draft" }));
  });

  it("denies unauthenticated access", async () => {
    const context = testEnvironment.unauthenticatedContext();
    const report = doc(context.firestore(), "docuAlignReports", "report-4");

    await assertFails(setDoc(report, { status: "draft" }));
    await assertFails(getDoc(report));
  });

  describe("docuAlignPublicShares (public share links)", () => {
    const SHARES = "docuAlignPublicShares";
    const TOKEN = "aB3dEfGh1JkLmNoPqRsTuVwXyZ012345";

    function sharePayload(overrides = {}) {
      return {
        reportId: "report-1",
        reportName: "rak-report",
        sourceFileName: "rak-report.xlsx",
        status: "complete",
        pdfUrl: "SampleDocuments/SampleOutput.pdf",
        publishedAt: new Date(),
        ...overrides,
      };
    }

    function seedShare() {
      return testEnvironment.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), SHARES, TOKEN), sharePayload());
      });
    }

    it("allows anyone, even unauthenticated, to get a share by its token", async () => {
      await seedShare();
      const context = testEnvironment.unauthenticatedContext();
      await assertSucceeds(getDoc(doc(context.firestore(), SHARES, TOKEN)));
    });

    it("denies listing the shares collection so tokens cannot be enumerated", async () => {
      await seedShare();
      const context = testEnvironment.unauthenticatedContext();
      await assertFails(getDocs(collection(context.firestore(), SHARES)));

      const staff = testEnvironment.authenticatedContext("staff", {
        email: "ken@rakmat.com.sg",
        email_verified: true,
      });
      await assertFails(getDocs(collection(staff.firestore(), SHARES)));
    });

    it("allows approved staff to publish a valid share", async () => {
      const context = testEnvironment.authenticatedContext("staff", {
        email: "ken@rakmat.com.sg",
        email_verified: true,
      });
      await assertSucceeds(
        setDoc(doc(context.firestore(), SHARES, TOKEN), sharePayload()),
      );
    });

    it("denies publishing for unauthenticated and non-allowlisted users", async () => {
      const anonymous = testEnvironment.unauthenticatedContext();
      await assertFails(
        setDoc(doc(anonymous.firestore(), SHARES, TOKEN), sharePayload()),
      );

      const outsider = testEnvironment.authenticatedContext("outsider", {
        email: "outside@example.com",
        email_verified: true,
      });
      await assertFails(
        setDoc(doc(outsider.firestore(), SHARES, TOKEN), sharePayload()),
      );
    });

    it("denies publishing under a malformed document token", async () => {
      const context = testEnvironment.authenticatedContext("staff", {
        email: "ken@rakmat.com.sg",
        email_verified: true,
      });
      await assertFails(
        setDoc(doc(context.firestore(), SHARES, "guessable"), sharePayload()),
      );
    });

    // reportTitle, clientName and jobRef are optional public display fields:
    // workbook cover values the sender chose to publish, never derived PII.
    // `isNullOrShortStr` accepts each absent, null, or as a string of at most
    // 200 characters, and nothing else.
    it("allows display fields that are null, as older clients send them, or short strings", async () => {
      const context = testEnvironment.authenticatedContext("staff", {
        email: "ken@rakmat.com.sg",
        email_verified: true,
      });
      await assertSucceeds(
        setDoc(
          doc(context.firestore(), SHARES, TOKEN),
          sharePayload({
            reportTitle: null,
            clientName: null,
            jobRef: null,
          }),
        ),
      );
      // A second write to the same token would be an update, which shares
      // never allow, so the short-string case publishes under its own token.
      await assertSucceeds(
        setDoc(
          doc(context.firestore(), SHARES, "Zy9xWvUt8sRqPoNm7lKjIhGf6eDcBa54"),
          sharePayload({
            reportTitle: "Sand Quality Test Report",
            clientName: "x".repeat(200),
            jobRef: "X-2026-522-2",
          }),
        ),
      );
    });

    it("denies display fields that are oversized or not strings", async () => {
      const context = testEnvironment.authenticatedContext("staff", {
        email: "ken@rakmat.com.sg",
        email_verified: true,
      });
      for (const field of ["reportTitle", "clientName", "jobRef"]) {
        await assertFails(
          setDoc(
            doc(context.firestore(), SHARES, TOKEN),
            sharePayload({ [field]: "x".repeat(201) }),
          ),
        );
        await assertFails(
          setDoc(
            doc(context.firestore(), SHARES, TOKEN),
            sharePayload({ [field]: 12345 }),
          ),
        );
      }
    });

    it("denies oversized or non-string required fields", async () => {
      const context = testEnvironment.authenticatedContext("staff", {
        email: "ken@rakmat.com.sg",
        email_verified: true,
      });
      await assertFails(
        setDoc(
          doc(context.firestore(), SHARES, TOKEN),
          sharePayload({ reportName: "x".repeat(201) }),
        ),
      );
      await assertFails(
        setDoc(
          doc(context.firestore(), SHARES, TOKEN),
          sharePayload({ status: 12345 }),
        ),
      );
    });

    it("allows publishing a generated document's serialised worksheet data", async () => {
      const context = testEnvironment.authenticatedContext("staff", {
        email: "ken@rakmat.com.sg",
        email_verified: true,
      });
      await assertSucceeds(
        setDoc(
          doc(context.firestore(), SHARES, TOKEN),
          sharePayload({
            documentSlug: "X-2026-522-2-DS1",
            documentData: JSON.stringify([
              { heading: "DS1  (2)", columns: ["A", "B"], rows: [["Sieve", "19.7"]] },
            ]),
          }),
        ),
      );
    });

    it("denies document data beyond the published size ceiling", async () => {
      const context = testEnvironment.authenticatedContext("staff", {
        email: "ken@rakmat.com.sg",
        email_verified: true,
      });
      await assertFails(
        setDoc(
          doc(context.firestore(), SHARES, TOKEN),
          sharePayload({ documentData: "x".repeat(100001) }),
        ),
      );
      await assertFails(
        setDoc(
          doc(context.firestore(), SHARES, TOKEN),
          sharePayload({ documentData: { rows: [] } }),
        ),
      );
    });

    it("denies publishing extra fields such as staff emails", async () => {
      const context = testEnvironment.authenticatedContext("staff", {
        email: "ken@rakmat.com.sg",
        email_verified: true,
      });
      await assertFails(
        setDoc(
          doc(context.firestore(), SHARES, TOKEN),
          sharePayload({ createdBy: "staff@rakmat.com.sg" }),
        ),
      );
    });

    it("keeps published shares immutable, while staff can revoke them", async () => {
      await seedShare();
      const context = testEnvironment.authenticatedContext("staff", {
        email: "ken@rakmat.com.sg",
        email_verified: true,
      });
      await assertFails(
        updateDoc(doc(context.firestore(), SHARES, TOKEN), { status: "edited" }),
      );
      await assertSucceeds(deleteDoc(doc(context.firestore(), SHARES, TOKEN)));
    });

    it("denies revocation by unauthenticated users", async () => {
      await seedShare();
      const context = testEnvironment.unauthenticatedContext();
      await assertFails(deleteDoc(doc(context.firestore(), SHARES, TOKEN)));
    });
  });

  describe("docuAlignPublicBundles (grouped share links)", () => {
    const BUNDLES = "docuAlignPublicBundles";
    const TOKEN = "Bb3dEfGh1JkLmNoPqRsTuVwXyZ012345";

    function shareTokenFor(index) {
      // Deterministic, well-formed 32-char alphanumeric share tokens.
      return `S${String(index).padStart(3, "0")}EfGh1JkLmNoPqRsTuVwXyZ012345`;
    }

    function shareTokens(count) {
      return Array.from({ length: count }, (_, i) => shareTokenFor(i));
    }

    function bundlePayload(overrides = {}) {
      return {
        bundleName: "Customer pack",
        shareTokens: [shareTokenFor(1), shareTokenFor(2)],
        publishedAt: new Date(),
        ...overrides,
      };
    }

    function staffContext() {
      return testEnvironment.authenticatedContext("staff", {
        email: "ken@rakmat.com.sg",
        email_verified: true,
      });
    }

    function seedBundle() {
      return testEnvironment.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), BUNDLES, TOKEN), bundlePayload());
      });
    }

    it("allows anyone, even unauthenticated, to get a bundle by its token", async () => {
      await seedBundle();
      const context = testEnvironment.unauthenticatedContext();
      await assertSucceeds(getDoc(doc(context.firestore(), BUNDLES, TOKEN)));
    });

    it("denies listing bundles so tokens cannot be enumerated", async () => {
      await seedBundle();
      const anonymous = testEnvironment.unauthenticatedContext();
      await assertFails(getDocs(collection(anonymous.firestore(), BUNDLES)));
      await assertFails(getDocs(collection(staffContext().firestore(), BUNDLES)));
    });

    it("allows approved staff to publish a valid bundle up to the cap", async () => {
      const context = staffContext();
      await assertSucceeds(
        setDoc(doc(context.firestore(), BUNDLES, TOKEN), bundlePayload()),
      );

      // A saved report expands to roughly seven documents, so a package of any
      // realistic size sits far above the 25 members the unrolled validator
      // could afford. Assert the whole cap, not a token sample of it.
      const fullPayload = bundlePayload({ shareTokens: shareTokens(250) });
      const fullToken = "Cc3dEfGh1JkLmNoPqRsTuVwXyZ012345";
      await assertSucceeds(
        setDoc(doc(context.firestore(), BUNDLES, fullToken), fullPayload),
      );
    });

    it("denies bundles that are empty or above the 250 document cap", async () => {
      const context = staffContext();
      await assertFails(
        setDoc(doc(context.firestore(), BUNDLES, TOKEN), bundlePayload({ shareTokens: [] })),
      );
      await assertFails(
        setDoc(
          doc(context.firestore(), BUNDLES, TOKEN),
          bundlePayload({ shareTokens: shareTokens(251) }),
        ),
      );
    });

    it("denies bundles with malformed member tokens or extra fields", async () => {
      const context = staffContext();
      await assertFails(
        setDoc(
          doc(context.firestore(), BUNDLES, TOKEN),
          bundlePayload({ shareTokens: [shareTokenFor(1), "guessable"] }),
        ),
      );
      // Members are validated as one joined string, so a member carrying the
      // separator would satisfy the pattern on its own if the joined length
      // were not pinned to the list size. Keep that hole shut.
      await assertFails(
        setDoc(
          doc(context.firestore(), BUNDLES, TOKEN),
          bundlePayload({
            shareTokens: [`${shareTokenFor(1)},${shareTokenFor(2)}`],
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(context.firestore(), BUNDLES, TOKEN),
          bundlePayload({ shareTokens: [shareTokenFor(1), 42] }),
        ),
      );
      await assertFails(
        setDoc(
          doc(context.firestore(), BUNDLES, TOKEN),
          bundlePayload({ createdBy: "staff@rakmat.com.sg" }),
        ),
      );
    });

    it("denies publishing for outsiders and under malformed tokens", async () => {
      const anonymous = testEnvironment.unauthenticatedContext();
      await assertFails(
        setDoc(doc(anonymous.firestore(), BUNDLES, TOKEN), bundlePayload()),
      );

      const outsider = testEnvironment.authenticatedContext("outsider", {
        email: "outside@example.com",
        email_verified: true,
      });
      await assertFails(
        setDoc(doc(outsider.firestore(), BUNDLES, TOKEN), bundlePayload()),
      );

      await assertFails(
        setDoc(doc(staffContext().firestore(), BUNDLES, "guessable"), bundlePayload()),
      );
    });

    it("keeps bundles immutable, while staff can revoke them", async () => {
      await seedBundle();
      const context = staffContext();
      await assertFails(
        updateDoc(doc(context.firestore(), BUNDLES, TOKEN), { bundleName: "edited" }),
      );
      await assertSucceeds(deleteDoc(doc(context.firestore(), BUNDLES, TOKEN)));

      await seedBundle();
      const anonymous = testEnvironment.unauthenticatedContext();
      await assertFails(deleteDoc(doc(anonymous.firestore(), BUNDLES, TOKEN)));
    });
  });
});
