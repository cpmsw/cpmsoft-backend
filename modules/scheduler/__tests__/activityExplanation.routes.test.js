"use strict";

// ==================================================
// CPMSOFT - ACTIVITY EXPLANATION API TESTS
// ==================================================

const test = require("node:test");
const assert = require("node:assert/strict");

const Fastify = require("fastify");

const scheduler =
  require("cpmsoft-core/scheduler");

const accessService =
  require("../../../services/access.service");

const activityRoutes =
  require("../activity.routes");


// ==================================================
// TEST CONSTANTS
// ==================================================

const TENANT =
  "11111111-1111-4111-8111-111111111111";

const USER =
  "33333333-3333-4333-8333-333333333333";

const SCHEDULE =
  "22222222-2222-4222-8222-222222222222";

const ACTIVITY =
  "44444444-4444-4444-8444-444444444444";

const OTHER_TENANT =
  "55555555-5555-4555-8555-555555555555";

const URL =
  `/schedules/${SCHEDULE}` +
  `/activities/${ACTIVITY}/explanation`;


// ==================================================
// ISOLATED FASTIFY TEST SERVER
// ==================================================

async function createTestApp(t, {
  authenticated = true,
  allowed = true,
  tenantId = TENANT,
  permissionFailure = false
} = {}) {

  const app = Fastify({
    logger: false
  });

  const permissionMock = t.mock.method(
    accessService,
    "hasPermission",
    async () => {

      if (permissionFailure) {
        throw new Error(
          "Simulated permission failure"
        );
      }

      return allowed;
    }
  );

  app.addHook("onRequest", async request => {

    if (authenticated) {

      request.user = {
        userId: USER,
        tenantId
      };
    }
  });

  app.register(activityRoutes, {
    prefix: "/schedules"
  });

  t.after(async () => {
    await app.close();
  });

  await app.ready();

  return {
    app,
    permissionMock
  };
}


// ==================================================
// TEST HELPERS
// ==================================================

function makeExplanation(overrides = {}) {

  return {
    scheduleId: SCHEDULE,
    activityId: ACTIVITY,
    revision: "85",
    evidenceSource: "SAVED_SNAPSHOT",
    verified: true,

    explanation: {
      activityId: ACTIVITY,
      activityName: "Test Activity",
      itemType: "TASK",
      supported: true,
      durationMinutes: 480,
      totalFloatMinutes: 0,
      isCritical: true,
      notes: [
        "Test calculation explanation."
      ]
    },

    ...overrides
  };
}


function makeServiceError(
  message,
  code,
  statusCode
) {

  const error = new Error(message);

  error.code = code;
  error.statusCode = statusCode;

  return error;
}


function mockExplanation(
  t,
  result = makeExplanation()
) {

  return t.mock.method(
    scheduler.cpmReadOnly,
    "getActivityExplanation",
    async () => result
  );
}


// ==================================================
// SUCCESSFUL RESPONSES
// ==================================================

test(
  "retrieves a saved activity explanation",
  async t => {

    const expected = makeExplanation();

    const explanationMock =
      mockExplanation(t, expected);

    const { app, permissionMock } =
      await createTestApp(t);

    const response = await app.inject({
      method: "GET",
      url: URL
    });

    assert.equal(
      response.statusCode,
      200
    );

    assert.deepEqual(
      response.json(),
      expected
    );

    assert.equal(
      explanationMock.mock.callCount(),
      1
    );

    assert.deepEqual(
      explanationMock.mock.calls[0].arguments,
      [TENANT, SCHEDULE, ACTIVITY]
    );

    assert.deepEqual(
      permissionMock.mock.calls[0].arguments,
      [TENANT, USER, "projects.view"]
    );
  }
);


test(
  "returns reconstructed calculation evidence",
  async t => {

    const expected = makeExplanation({
      evidenceSource: "RECONSTRUCTED"
    });

    mockExplanation(t, expected);

    const { app } =
      await createTestApp(t);

    const response = await app.inject({
      method: "GET",
      url: URL
    });

    assert.equal(response.statusCode, 200);

    assert.deepEqual(
      response.json(),
      expected
    );
  }
);


test(
  "returns unverified evidence without an explanation",
  async t => {

    const expected = makeExplanation({
      evidenceSource: "RECONSTRUCTED",
      verified: false,
      code: "CPM_SAVED_RESULTS_MISMATCH",
      message:
        "The available CPM calculation evidence " +
        "does not match the saved schedule results. " +
        "An explanation cannot be verified.",
      mismatchCount: 1,
      explanation: null
    });

    mockExplanation(t, expected);

    const { app } =
      await createTestApp(t);

    const response = await app.inject({
      method: "GET",
      url: URL
    });

    assert.equal(response.statusCode, 200);

    assert.deepEqual(
      response.json(),
      expected
    );
  }
);


test(
  "returns unsupported summary activity explanation",
  async t => {

    const expected = makeExplanation({
      verified: false,

      explanation: {
        activityId: ACTIVITY,
        activityName: "Summary Activity",
        itemType: "SUMMARY",
        supported: false,
        notes: [
          "This is a summary activity. " +
          "Its dates are rolled up from " +
          "its child activities."
        ]
      }
    });

    mockExplanation(t, expected);

    const { app } =
      await createTestApp(t);

    const response = await app.inject({
      method: "GET",
      url: URL
    });

    assert.equal(response.statusCode, 200);

    assert.deepEqual(
      response.json(),
      expected
    );
  }
);


// ==================================================
// AUTHENTICATION AND AUTHORIZATION
// ==================================================

test(
  "rejects requests without authentication",
  async t => {

    const explanationMock =
      mockExplanation(t);

    const { app, permissionMock } =
      await createTestApp(t, {
        authenticated: false
      });

    const response = await app.inject({
      method: "GET",
      url: URL
    });

    assert.equal(response.statusCode, 401);

    assert.equal(
      response.json().code,
      "AUTH_CONTEXT_MISSING"
    );

    assert.equal(
      permissionMock.mock.callCount(),
      0
    );

    assert.equal(
      explanationMock.mock.callCount(),
      0
    );
  }
);


test(
  "rejects requests without projects.view",
  async t => {

    const explanationMock =
      mockExplanation(t);

    const { app, permissionMock } =
      await createTestApp(t, {
        allowed: false
      });

    const response = await app.inject({
      method: "GET",
      url: URL
    });

    assert.equal(response.statusCode, 403);

    assert.equal(
      response.json().code,
      "PERMISSION_DENIED"
    );

    assert.deepEqual(
      permissionMock.mock.calls[0].arguments,
      [TENANT, USER, "projects.view"]
    );

    assert.equal(
      explanationMock.mock.callCount(),
      0
    );
  }
);


test(
  "rejects requests when permission verification fails",
  async t => {

    const explanationMock =
      mockExplanation(t);

    const { app } =
      await createTestApp(t, {
        permissionFailure: true
      });

    const response = await app.inject({
      method: "GET",
      url: URL
    });

    assert.equal(response.statusCode, 500);

    assert.equal(
      response.json().code,
      "PERMISSION_CHECK_FAILED"
    );

    assert.equal(
      explanationMock.mock.callCount(),
      0
    );
  }
);


// ==================================================
// PARAMETER VALIDATION
// ==================================================

test(
  "rejects an invalid schedule UUID",
  async t => {

    const explanationMock =
      mockExplanation(t);

    const { app } =
      await createTestApp(t);

    const response = await app.inject({
      method: "GET",
      url:
        `/schedules/invalid-id` +
        `/activities/${ACTIVITY}/explanation`
    });

    assert.equal(response.statusCode, 400);

    assert.equal(
      explanationMock.mock.callCount(),
      0
    );
  }
);


test(
  "rejects an invalid activity UUID",
  async t => {

    const explanationMock =
      mockExplanation(t);

    const { app } =
      await createTestApp(t);

    const response = await app.inject({
      method: "GET",
      url:
        `/schedules/${SCHEDULE}` +
        `/activities/invalid-id/explanation`
    });

    assert.equal(response.statusCode, 400);

    assert.equal(
      explanationMock.mock.callCount(),
      0
    );
  }
);


// ==================================================
// TENANT ISOLATION
// ==================================================

test(
  "uses the authenticated tenant instead of request values",
  async t => {

    const explanationMock =
      mockExplanation(t);

    const { app, permissionMock } =
      await createTestApp(t);

    const response = await app.inject({
      method: "GET",

      url:
        `${URL}?tenantId=${OTHER_TENANT}`,

      headers: {
        "x-tenant-id": OTHER_TENANT
      }
    });

    assert.equal(response.statusCode, 200);

    assert.deepEqual(
      explanationMock.mock.calls[0].arguments,
      [TENANT, SCHEDULE, ACTIVITY]
    );

    assert.deepEqual(
      permissionMock.mock.calls[0].arguments,
      [TENANT, USER, "projects.view"]
    );
  }
);


test(
  "returns 404 when the service rejects cross-tenant access",
  async t => {

    const explanationMock = t.mock.method(
      scheduler.cpmReadOnly,
      "getActivityExplanation",
      async tenantId => {

        if (tenantId !== TENANT) {

          throw makeServiceError(
            "Schedule not found or inactive.",
            "SCHEDULE_NOT_FOUND",
            404
          );
        }

        return makeExplanation();
      }
    );

    const { app, permissionMock } =
      await createTestApp(t, {
        tenantId: OTHER_TENANT
      });

    const response = await app.inject({
      method: "GET",
      url: URL
    });

    assert.equal(response.statusCode, 404);

    assert.equal(
      response.json().code,
      "SCHEDULE_NOT_FOUND"
    );

    assert.deepEqual(
      explanationMock.mock.calls[0].arguments,
      [OTHER_TENANT, SCHEDULE, ACTIVITY]
    );

    assert.deepEqual(
      permissionMock.mock.calls[0].arguments,
      [OTHER_TENANT, USER, "projects.view"]
    );
  }
);


// ==================================================
// SERVICE ERROR RESPONSES
// ==================================================

const errorScenarios = [
  {
    name: "unknown schedule",
    message: "Schedule not found or inactive.",
    code: "SCHEDULE_NOT_FOUND",
    statusCode: 404
  },
  {
    name: "inactive schedule",
    message: "Schedule not found or inactive.",
    code: "SCHEDULE_NOT_FOUND",
    statusCode: 404
  },
  {
    name: "unknown activity",
    message: "Activity not found or inactive.",
    code: "ACTIVITY_NOT_FOUND",
    statusCode: 404
  },
  {
    name: "inactive activity",
    message: "Activity not found or inactive.",
    code: "ACTIVITY_NOT_FOUND",
    statusCode: 404
  },
  {
    name: "calculation conflict",
    message: "Simulated calculation conflict.",
    code: "CPM_TEST_CONFLICT",
    statusCode: 409
  }
];


for (const scenario of errorScenarios) {

  test(
    `returns ${scenario.statusCode} for ${scenario.name}`,
    async t => {

      const explanationMock = t.mock.method(
        scheduler.cpmReadOnly,
        "getActivityExplanation",
        async () => {

          throw makeServiceError(
            scenario.message,
            scenario.code,
            scenario.statusCode
          );
        }
      );

      const { app } =
        await createTestApp(t);

      const response = await app.inject({
        method: "GET",
        url: URL
      });

      assert.equal(
        response.statusCode,
        scenario.statusCode
      );

      assert.equal(
        response.json().code,
        scenario.code
      );

      assert.equal(
        response.json().message,
        scenario.message
      );

      assert.equal(
        explanationMock.mock.callCount(),
        1
      );
    }
  );
}


// ==================================================
// RECOVERY AFTER SERVICE ERROR
// ==================================================

test(
  "endpoint remains usable after a service error",
  async t => {

    let calls = 0;

    t.mock.method(
      scheduler.cpmReadOnly,
      "getActivityExplanation",
      async () => {

        calls++;

        if (calls === 1) {

          throw makeServiceError(
            "Activity not found or inactive.",
            "ACTIVITY_NOT_FOUND",
            404
          );
        }

        return makeExplanation();
      }
    );

    const { app } =
      await createTestApp(t);

    const first = await app.inject({
      method: "GET",
      url: URL
    });

    assert.equal(first.statusCode, 404);

    const second = await app.inject({
      method: "GET",
      url: URL
    });

    assert.equal(second.statusCode, 200);

    assert.equal(
      second.json().verified,
      true
    );

    assert.equal(calls, 2);
  }
);