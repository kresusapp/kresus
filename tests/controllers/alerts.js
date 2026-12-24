import assert from 'node:assert';

import { update } from '../../server/controllers/alerts';
import { Access, Account, Alert, User } from '../../server/models';

import { makeReq, makeRes } from './helpers';

async function createAccount(userId, vendorAccountId) {
    const access = await Access.create(userId, {
        vendorId: 'manual',
        fields: [
            { name: 'login', value: 'login' },
            { name: 'password', value: 'password' },
        ],
    });
    const account = await Account.create(userId, {
        accessId: access.id,
        vendorAccountId,
        label: vendorAccountId,
        initialBalance: 0,
        importDate: new Date(),
        lastCheckDate: new Date(),
    });
    return { access, account };
}

describe('alerts controller', () => {
    let USER_ID = null;
    let access = null;
    let account = null;
    let alert = null;

    let otherUserId = null;
    let otherAccount = null;

    before(async () => {
        // Reload the USER_ID from the database, since process.kresus.defaultUser.id might have
        // been clobbered by another test.
        const users = await User.all();
        assert.ok(users.length, 'user should have been created!');
        USER_ID = users[0].id;

        ({ access, account } = await createAccount(USER_ID, 'alerts-controller-account'));

        const otherUser = await User.create({ login: 'alerts-controller-other-user' });
        otherUserId = otherUser.id;
        ({ account: otherAccount } = await createAccount(
            otherUserId,
            'alerts-controller-other-account'
        ));
    });

    beforeEach(async () => {
        if (alert !== null) {
            await Alert.destroy(USER_ID, alert.id);
        }
        alert = await Alert.create(USER_ID, {
            accountId: account.id,
            type: 'balance',
            limit: 100,
            order: 'lt',
        });
    });

    after(async () => {
        // Destroying the access cascades the deletion of its account and alerts; destroying the
        // other user cascades the deletion of all their data.
        await Access.destroy(USER_ID, access.id);
        await User.destroy(otherUserId);
    });

    async function callUpdate(body) {
        const req = makeReq({ userId: USER_ID, body, preloaded: { alert } });
        const res = makeRes();
        await update(req, res);
        return res;
    }

    describe('update', () => {
        it('should update an editable field', async () => {
            const res = await callUpdate({ limit: 5 });

            assert.strictEqual(res.statusCode, 200);
            assert.strictEqual((await Alert.find(USER_ID, alert.id)).limit, 5);
        });

        it('should refuse to change the alert type', async () => {
            const res = await callUpdate({ type: 'report' });

            assert.strictEqual(res.statusCode, 400);
            assert.strictEqual(res.body.message, "can't update an alert type");
        });

        it(`should refuse to change the alert's userId`, async () => {
            const res = await callUpdate({ userId: otherUserId });

            assert.strictEqual(res.statusCode, 400);
            assert.ok(await Alert.find(USER_ID, alert.id));
            assert.strictEqual((await Alert.all(otherUserId)).length, 0);
        });

        it(`should refuse to change the alert's account`, async () => {
            const res = await callUpdate({ accountId: otherAccount.id });

            assert.strictEqual(res.statusCode, 400);
            assert.strictEqual((await Alert.find(USER_ID, alert.id)).accountId, account.id);
        });
    });
});
