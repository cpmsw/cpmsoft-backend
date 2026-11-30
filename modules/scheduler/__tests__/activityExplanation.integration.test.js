
"use strict";

// CPMSOFT - Activity Explanation API integration tests.
// Run only against an authorized test database.
// RUN_SCHEDULER_INTEGRATION=1
// Requires DB_PASSWORD and CPMSOFT_BATCH_PREVIEW_SECRET.

const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");
const { randomUUID } = require("node:crypto");

const enabled =
  process.env.RUN_SCHEDULER_INTEGRATION === "1";

const TENANT_ID =
  "499a820f-5f20-40e6-ac85-feb6028216f7";

const CALENDAR_ID =
  "29f179bb-4584-4d89-9ccc-b7a8b09980b7";

const pool = enabled
  ? new Pool({
    host: "127.0.0.1",
    port: 5432,
    database: "appdb",
    user: "cpmsoft_user",
    password: process.env.DB_PASSWORD,
    max: 5
  })
  : null;

async function findTestUser(client) {
  const result = await client.query(
    `
      SELECT created_by AS id
      FROM schedules
      WHERE tenant_id = $1
        AND created_by IS NOT NULL
      LIMIT 1
    `,
    [TENANT_ID]
  );

  assert.ok(
    result.rowCount > 0,
    "An existing test user is required"
  );

  return result.rows[0].id;
}

async function createFixture(client, activityCount = 2) {
  const userId = await findTestUser(client);
  const scheduleId = randomUUID();

  await client.query(
    `
      INSERT INTO schedules (
        id,
        tenant_id,
        schedule_name,
        schedule_number,
        status,
        schedule_start,
        default_calendar_id,
        time_zone,
        is_active,
        created_by
      )
      VALUES (
        $1, $2, $3, $4, 'DRAFT',
        $5, $6, $7, true, $8
      )
    `,
    [
      scheduleId,
      TENANT_ID,
      "Critical Path Snapshot Integration",
      `CPS-${scheduleId.slice(0, 8)}`,
      "2026-11-09T14:00:00.000Z",
      CALENDAR_ID,
      "America/New_York",
      userId
    ]
  );

  const activities = [];

  for (let index = 0; index < activityCount; index++) {
    const id = randomUUID();
    const name = `Critical Path Test ${index + 1}`;

    await client.query(
      `
        INSERT INTO schedule_activities (
          id,
          tenant_id,
          schedule_id,
          sort_order,
          activity_code,
          activity_name,
          description,
          item_type,
          duration_minutes,
          percent_complete,
          is_active,
          created_by
        )
        VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, 'TASK', 480, 0, true, $8
        )
      `,
      [
        id,
        TENANT_ID,
        scheduleId,
        index + 1,
        `CP${index + 1}`,
        name,
        "Original description",
        userId
      ]
    );

    activities.push({
      id,
      name,
      sortOrder: index + 1
    });
  }

  return {
    scheduleId,
    userId,
    activities
  };
}

async function getRevision(client, fixture) {
  const result = await client.query(
    `
      SELECT revision
      FROM schedules
      WHERE tenant_id = $1
        AND id = $2
    `,
    [TENANT_ID, fixture.scheduleId]
  );

  assert.equal(result.rowCount, 1);

  return String(result.rows[0].revision);
}

async function getDescription(client, fixture) {
  const result = await client.query(
    `
      SELECT description
      FROM schedule_activities
      WHERE tenant_id = $1
        AND schedule_id = $2
        AND id = $3
    `,
    [
      TENANT_ID,
      fixture.scheduleId,
      fixture.activities[0].id
    ]
  );

  assert.equal(result.rowCount, 1);

  return result.rows[0].description;
}

async function getSnapshots(client, fixture) {
  const result = await client.query(
    `
      SELECT
        id,
        schedule_revision,
        path_count,
        calculation_evidence
      FROM schedule_critical_path_snapshots
      WHERE tenant_id = $1
        AND schedule_id = $2
      ORDER BY schedule_revision
    `,
    [TENANT_ID, fixture.scheduleId]
  );

  return result.rows;
}

async function getPaths(client, snapshotId) {
  const result = await client.query(
    `
      SELECT
        path_number,
        activities,
        relationships
      FROM schedule_critical_paths
      WHERE tenant_id = $1
        AND snapshot_id = $2
      ORDER BY path_number
    `,
    [TENANT_ID, snapshotId]
  );

  return result.rows;
}

function makeActivityRow(activity, description) {
  return {
    id: activity.id,
    item_type: "TASK",
    activity_name: activity.name,
    description,
    sort_order: activity.sortOrder,
    working_duration: 1,
    percent_complete: 0,
    parent_id: null,
    calendar_id: null
  };
}

function makeChangeSet(fixture, description) {
  const activity = fixture.activities[0];

  return {
    activities: {
      added: [],
      modified: [
        {
          id: activity.id,
          before: makeActivityRow(
            activity,
            "Original description"
          ),
          after: makeActivityRow(
            activity,
            description
          )
        }
      ],
      deleted: []
    },
    relationships: {
      added: [],
      modified: [],
      deleted: []
    }
  };
}

async function cleanupFixture(client, fixture) {
  if (!fixture) return;

  await client.query(
    `
      DELETE FROM audit_history
      WHERE tenant_id = $1
        AND parent_type = 'schedule'
        AND parent_id = $2
    `,
    [TENANT_ID, fixture.scheduleId]
  );

  // Snapshot paths are removed through the
  // snapshot foreign-key cascade.
  await client.query(
    `
      DELETE FROM schedule_critical_path_snapshots
      WHERE tenant_id = $1
        AND schedule_id = $2
    `,
    [TENANT_ID, fixture.scheduleId]
  );

  await client.query(
    `
      DELETE FROM schedule_relationships
      WHERE tenant_id = $1
        AND schedule_id = $2
    `,
    [TENANT_ID, fixture.scheduleId]
  );

  await client.query(
    `
      DELETE FROM schedule_activities
      WHERE tenant_id = $1
        AND schedule_id = $2
    `,
    [TENANT_ID, fixture.scheduleId]
  );

  await client.query(
    `
      DELETE FROM schedules
      WHERE tenant_id = $1
        AND id = $2
    `,
    [TENANT_ID, fixture.scheduleId]
  );
}

// ==================================================
// CAPTURE DATABASE STATE
// ==================================================

async function captureDatabaseState(client, fixture) {
  const tables = [
    {
      name: "schedules",
      condition: "id = $2"
    },
    {
      name: "schedule_activities",
      condition: "schedule_id = $2"
    },
    {
      name: "schedule_relationships",
      condition: "schedule_id = $2"
    },
    {
      name: "schedule_critical_path_snapshots",
      condition: "schedule_id = $2"
    },
    {
      name: "audit_history",
      condition:
        "parent_type = 'schedule' AND parent_id = $2"
    }
  ];

  const state = {};

  for (const table of tables) {
    const result = await client.query(
      `
        SELECT *
        FROM ${table.name}
        WHERE tenant_id = $1
          AND ${table.condition}
        ORDER BY id
      `,
      [TENANT_ID, fixture.scheduleId]
    );

    state[table.name] = result.rows;
  }

  const paths = await client.query(
    `
      SELECT p.*
      FROM schedule_critical_paths p
      JOIN schedule_critical_path_snapshots s
        ON s.id = p.snapshot_id
       AND s.tenant_id = p.tenant_id
      WHERE s.tenant_id = $1
        AND s.schedule_id = $2
      ORDER BY p.id
    `,
    [TENANT_ID, fixture.scheduleId]
  );

  state.schedule_critical_paths = paths.rows;

  return state;
}
// ==================================================
// ACTIVITY EXPLANATION API INTEGRATION
// ==================================================

const Fastify = require("fastify");
const jwt = require("jsonwebtoken");

const authDb =
  require("cpmsoft-core/common/db/authDb");

const appDb =
  require("cpmsoft-core/common/db/appDb");

const scheduler =
  require("cpmsoft-core/scheduler");

const accessService =
  require("../../../services/access.service");

const apiGuard =
  require("../../../middleware/apiGuard");

const activityRoutes =
  require("../activity.routes");

const PREFIX =
  "/api/scheduler/schedules";


// ==================================================
// FIND AUTHORIZED TEST ACCOUNTS
// ==================================================

async function findTestAccounts() {

  const result = await authDb.query(`
    SELECT id, tenant_id
    FROM users
    WHERE is_active = true
      AND is_verified = true
      AND is_unsubscribed = false
    ORDER BY id
  `);

  const accounts = {
    allowed: null,
    denied: null,
    otherTenant: null
  };

  for (const user of result.rows) {

    const allowed =
      await accessService.hasPermission(
        user.tenant_id,
        user.id,
        "projects.view"
      );

    if (user.tenant_id === TENANT_ID) {

      if (allowed && !accounts.allowed) {
        accounts.allowed = user;
      }

      if (!allowed && !accounts.denied) {
        accounts.denied = user;
      }

    } else if (
      allowed &&
      !accounts.otherTenant
    ) {

      accounts.otherTenant = user;
    }

    if (
      accounts.allowed &&
      accounts.denied &&
      accounts.otherTenant
    ) {
      break;
    }
  }

  assert.ok(
    accounts.allowed,
    "Test tenant requires an authorized user"
  );

  assert.ok(
    accounts.denied,
    "Test tenant requires a user without projects.view"
  );

  assert.ok(
    accounts.otherTenant,
    "Another tenant requires an authorized user"
  );

  return accounts;
}


// ==================================================
// INTEGRATION TEST SUITE
// ==================================================

test(
  "Activity explanation API PostgreSQL integration",
  { skip: !enabled },
  async t => {

    const previousSecret =
      process.env.JWT_SECRET;

    const testSecret =
      randomUUID() + randomUUID();

    process.env.JWT_SECRET =
      testSecret;

    const app = Fastify({
      logger: false
    });

    let client = null;
    let fixture = null;

    try {

      // --------------------------------------------
      // DATABASE SAFETY CHECK
      // --------------------------------------------

      assert.equal(
        process.env.DB_NAME || "appdb",
        "appdb",
        "Unexpected application database"
      );

      client = await pool.connect();

      const calendar = await client.query(
        `
          SELECT id
          FROM schedule_calendars
          WHERE id = $1
            AND tenant_id = $2
            AND is_active = true
        `,
        [CALENDAR_ID, TENANT_ID]
      );

      assert.equal(
        calendar.rowCount,
        1,
        "Required test calendar is unavailable"
      );


      // --------------------------------------------
      // FIND EXISTING TEST ACCOUNTS
      // --------------------------------------------

      const accounts =
        await findTestAccounts();


      // --------------------------------------------
      // CREATE DISPOSABLE FIXTURE
      // --------------------------------------------

      await client.query("BEGIN");

      try {

        fixture =
          await createFixture(client, 2);

        await client.query(
          `
            UPDATE schedule_activities
            SET duration_minutes = 240
            WHERE tenant_id = $1
              AND schedule_id = $2
              AND id = $3
          `,
          [
            TENANT_ID,
            fixture.scheduleId,
            fixture.activities[1].id
          ]
        );

        await client.query("COMMIT");

      } catch (error) {

        await client.query("ROLLBACK");

        fixture = null;

        throw error;
      }

      const activityA =
        fixture.activities[0].id;

      const activityB =
        fixture.activities[1].id;


      // --------------------------------------------
      // CALCULATE AND SAVE CPM RESULTS
      // --------------------------------------------

      const params = {
        tenantId: TENANT_ID,
        scheduleId: fixture.scheduleId,
        userId: accounts.allowed.id,

        expectedRevision:
          await getRevision(client, fixture),

        changeSet: makeChangeSet(
          fixture,
          "Activity explanation API integration"
        )
      };

      const preview =
        await scheduler.cpmBatchChange
          .previewBatchChanges(params);

      assert.ok(preview.previewToken);

      await scheduler.cpmBatchChange
        .applyBatchChanges({
          ...params,
          previewToken: preview.previewToken
        });

      const committedRevision =
        await getRevision(client, fixture);

      const snapshots =
        await getSnapshots(client, fixture);

      assert.equal(snapshots.length, 1);

      assert.equal(
        snapshots[0].calculation_evidence
          .evidenceVersion,
        1
      );


      // --------------------------------------------
      // REGISTER REAL API MIDDLEWARE
      // --------------------------------------------

      app.addHook(
        "onRequest",
        apiGuard
      );

      app.register(
        activityRoutes,
        {
          prefix: PREFIX
        }
      );

      await app.ready();


      // --------------------------------------------
      // JWT AND REQUEST HELPERS
      // --------------------------------------------

      function makeToken(
        account = accounts.allowed,
        overrides = {},
        options = {},
        secret = testSecret
      ) {

        return jwt.sign(
          {
            userId: account.id,
            tenantId: account.tenant_id,
            roles: [],
            permissions: [],
            ...overrides
          },
          secret,
          {
            expiresIn: "1h",
            ...options
          }
        );
      }


      async function request({
        activityId = activityA,
        scheduleId = fixture.scheduleId,
        token = makeToken(),
        query = "",
        headers = {}
      } = {}) {

        const requestHeaders = {
          ...headers
        };

        if (token !== null) {

          requestHeaders.authorization =
            `Bearer ${token}`;
        }

        return app.inject({
          method: "GET",

          url:
            `${PREFIX}/${scheduleId}` +
            `/activities/${activityId}` +
            `/explanation${query}`,

          headers: requestHeaders
        });
      }


      function assertError(
        response,
        status,
        code
      ) {

        assert.equal(
          response.statusCode,
          status,
          response.body
        );

        assert.equal(
          response.json().code,
          code
        );
      }


      // Capture state before all API requests.

      const originalState =
        await captureDatabaseState(
          client,
          fixture
        );


      // ============================================
      // AUTHENTICATION
      // ============================================

      await t.test(
        "Missing JWT returns 401",
        async () => {

          const response =
            await request({
              token: null
            });

          assertError(
            response,
            401,
            "AUTH_HEADER_MISSING"
          );
        }
      );


      await t.test(
        "Invalid JWT signature returns 401",
        async () => {

          const response =
            await request({
              token: makeToken(
                accounts.allowed,
                {},
                {},
                "incorrect-test-signing-secret"
              )
            });

          assertError(
            response,
            401,
            "INVALID_TOKEN"
          );
        }
      );


      await t.test(
        "Expired JWT returns 401",
        async () => {

          const response =
            await request({
              token: makeToken(
                accounts.allowed,
                {},
                {
                  expiresIn: -60
                }
              )
            });

          assertError(
            response,
            401,
            "TOKEN_EXPIRED"
          );
        }
      );


      await t.test(
        "JWT user and tenant mismatch returns 401",
        async () => {

          const response =
            await request({
              token: makeToken(
                accounts.allowed,
                {
                  tenantId:
                    accounts.otherTenant.tenant_id
                }
              )
            });

          assertError(
            response,
            401,
            "ACCOUNT_NOT_FOUND"
          );
        }
      );


      await t.test(
        "Unknown user returns 401",
        async () => {

          const response =
            await request({
              token: makeToken(
                accounts.allowed,
                {
                  userId: randomUUID()
                }
              )
            });

          assertError(
            response,
            401,
            "ACCOUNT_NOT_FOUND"
          );
        }
      );


      // ============================================
      // DATABASE-BACKED AUTHORIZATION
      // ============================================

      await t.test(
        "User without projects.view returns 403",
        async () => {

          const response =
            await request({
              token: makeToken(
                accounts.denied
              )
            });

          assertError(
            response,
            403,
            "PERMISSION_DENIED"
          );
        }
      );


      await t.test(
        "JWT permissions cannot override database permissions",
        async () => {

          const response =
            await request({
              token: makeToken(
                accounts.denied,
                {
                  roles: ["ADMIN"],
                  permissions: [
                    "projects.view",
                    "projects.edit"
                  ]
                }
              )
            });

          assertError(
            response,
            403,
            "PERMISSION_DENIED"
          );
        }
      );


      // ============================================
      // ACTUAL CPM EXPLANATIONS
      // ============================================

      await t.test(
        "Authorized user retrieves critical activity explanation",
        async () => {

          const response =
            await request();

          assert.equal(
            response.statusCode,
            200,
            response.body
          );

          const result =
            response.json();

          assert.equal(
            result.scheduleId,
            fixture.scheduleId
          );

          assert.equal(
            result.activityId,
            activityA
          );

          assert.equal(
            result.revision,
            committedRevision
          );

          assert.equal(
            result.verified,
            true
          );

          assert.equal(
            result.evidenceSource,
            "SAVED_SNAPSHOT"
          );

          assert.equal(
            result.explanation.isCritical,
            true
          );

          assert.equal(
            result.explanation.totalFloatMinutes,
            0
          );

          assert.equal(
            result.explanation.pathMembershipVerified,
            true
          );

          assert.ok(
            result.explanation
              .completionPaths.length > 0
          );
        }
      );


      await t.test(
        "Authorized user retrieves noncritical activity explanation",
        async () => {

          const response =
            await request({
              activityId: activityB
            });

          assert.equal(
            response.statusCode,
            200,
            response.body
          );

          const result =
            response.json();

          assert.equal(
            result.verified,
            true
          );

          assert.equal(
            result.evidenceSource,
            "SAVED_SNAPSHOT"
          );

          assert.equal(
            result.explanation.isCritical,
            false
          );

          assert.ok(
            result.explanation
              .totalFloatMinutes > 0
          );

          assert.equal(
            result.explanation.durationMinutes,
            240
          );

          assert.equal(
            result.explanation
              .completionPaths.length,
            0
          );
        }
      );


      // ============================================
      // TENANT ISOLATION
      // ============================================

      await t.test(
        "Authorized user from another tenant returns 404",
        async () => {

          const response =
            await request({
              token: makeToken(
                accounts.otherTenant
              )
            });

          assertError(
            response,
            404,
            "SCHEDULE_NOT_FOUND"
          );
        }
      );


      await t.test(
        "Request tenant values cannot override authenticated tenant",
        async () => {

          const otherTenant =
            accounts.otherTenant.tenant_id;

          const response =
            await request({
              query:
                `?tenantId=${otherTenant}`,

              headers: {
                "x-tenant-id":
                  otherTenant
              }
            });

          assert.equal(
            response.statusCode,
            200,
            response.body
          );

          assert.equal(
            response.json().verified,
            true
          );
        }
      );


      await t.test(
        "Cross-tenant request cannot override its tenant",
        async () => {

          const response =
            await request({
              token: makeToken(
                accounts.otherTenant
              ),

              query:
                `?tenantId=${TENANT_ID}`,

              headers: {
                "x-tenant-id":
                  TENANT_ID
              }
            });

          assertError(
            response,
            404,
            "SCHEDULE_NOT_FOUND"
          );
        }
      );


      // ============================================
      // MISSING RECORDS
      // ============================================

      await t.test(
        "Unknown activity returns 404",
        async () => {

          const response =
            await request({
              activityId: randomUUID()
            });

          assertError(
            response,
            404,
            "ACTIVITY_NOT_FOUND"
          );
        }
      );


      await t.test(
        "Unknown schedule returns 404",
        async () => {

          const response =
            await request({
              scheduleId: randomUUID()
            });

          assertError(
            response,
            404,
            "SCHEDULE_NOT_FOUND"
          );
        }
      );


      // ============================================
      // REQUEST VALIDATION
      // ============================================

      await t.test(
        "Invalid schedule UUID returns 400",
        async () => {

          const response =
            await request({
              scheduleId: "invalid"
            });

          assert.equal(
            response.statusCode,
            400
          );
        }
      );


      await t.test(
        "Invalid activity UUID returns 400",
        async () => {

          const response =
            await request({
              activityId: "invalid"
            });

          assert.equal(
            response.statusCode,
            400
          );
        }
      );


      // ============================================
      // READ-ONLY DATABASE VERIFICATION
      // ============================================

      await t.test(
        "Repeated explanation requests remain successful",
        async () => {

          for (
            const activityId of [
              activityA,
              activityB,
              activityA
            ]
          ) {

            const response =
              await request({
                activityId
              });

            assert.equal(
              response.statusCode,
              200,
              response.body
            );

            assert.equal(
              response.json().verified,
              true
            );
          }
        }
      );


      await t.test(
        "API requests do not modify schedule database state",
        async () => {

          const finalState =
            await captureDatabaseState(
              client,
              fixture
            );

          assert.deepEqual(
            finalState,
            originalState
          );

          assert.equal(
            await getRevision(
              client,
              fixture
            ),
            committedRevision
          );
        }
      );

    } finally {

      // --------------------------------------------
      // CLEANUP
      // --------------------------------------------

      try {

        await app.close();

      } finally {

        try {

          if (client && fixture) {

            await cleanupFixture(
              client,
              fixture
            );
          }

        } finally {

          if (client) {
            client.release();
          }

          try {

            await Promise.all([
              pool.end(),
              authDb.end(),
              appDb.end()
            ]);

          } finally {

            if (
              previousSecret === undefined
            ) {

              delete process.env.JWT_SECRET;

            } else {

              process.env.JWT_SECRET =
                previousSecret;
            }
          }
        }
      }
    }
  }
);