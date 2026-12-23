import assert from 'node:assert';

import { testEmail } from '../../server/controllers/instance';
import { clearLogs, getLogs } from '../../server/controllers/logs';
import { User } from '../../server/models';

import { makeReq, makeRes } from './helpers';

describe('administration rights', () => {
    let adminId = null;
    let nonAdminId = null;

    before(async () => {
        // Reload the admin from the database, since process.kresus.defaultUser might have been
        // clobbered by another test. The default user is always created as an administrator.
        const users = await User.all();
        assert.ok(users.length, 'user should have been created!');
        assert.ok(users[0].isAdmin, 'the default user should be an administrator');
        adminId = users[0].id;

        const nonAdmin = await User.create({ login: 'instance-controller-non-admin' });
        assert.strictEqual(nonAdmin.isAdmin, false);
        nonAdminId = nonAdmin.id;
    });

    after(async () => {
        await User.destroy(nonAdminId);
    });

    async function call(controller, userId, body) {
        const req = makeReq({ userId, body });
        const res = makeRes();
        await controller(req, res);
        return res;
    }

    describe('testEmail', () => {
        it('should refuse a non-administrator', async () => {
            const res = await call(testEmail, nonAdminId, { email: 'someone@example.org' });

            assert.strictEqual(res.statusCode, 403);
        });

        it('should let an administrator through', async () => {
            // Without any recipient, so that the request fails right after the rights check,
            // without trying to send any email.
            const res = await call(testEmail, adminId, {});

            assert.strictEqual(res.statusCode, 400);
        });
    });

    describe('logs', () => {
        it('should refuse to show the logs to a non-administrator', async () => {
            const res = await call(getLogs, nonAdminId);

            assert.strictEqual(res.statusCode, 403);
        });

        it('should show the logs to an administrator', async () => {
            const res = await call(getLogs, adminId);

            assert.strictEqual(res.statusCode, 200);
        });

        it('should refuse to clear the logs for a non-administrator', async () => {
            const res = await call(clearLogs, nonAdminId);

            assert.strictEqual(res.statusCode, 403);
        });

        it('should clear the logs for an administrator', async () => {
            const res = await call(clearLogs, adminId);

            assert.strictEqual(res.statusCode, 200);
        });
    });
});
