import assert from 'node:assert';

import { update } from '../../server/controllers/recurring-transactions';
import { Access, Account, RecurringTransaction, User } from '../../server/models';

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

describe('recurring transactions controller', () => {
    let USER_ID = null;
    let access = null;
    let account = null;
    let recurringTransaction = null;

    let otherUserId = null;
    let otherAccount = null;

    before(async () => {
        // Reload the USER_ID from the database, since process.kresus.defaultUser.id might have
        // been clobbered by another test.
        const users = await User.all();
        assert.ok(users.length, 'user should have been created!');
        USER_ID = users[0].id;

        ({ access, account } = await createAccount(USER_ID, 'recurring-controller-account'));

        const otherUser = await User.create({ login: 'recurring-controller-other-user' });
        otherUserId = otherUser.id;
        ({ account: otherAccount } = await createAccount(
            otherUserId,
            'recurring-controller-other-account'
        ));
    });

    beforeEach(async () => {
        if (recurringTransaction !== null) {
            await RecurringTransaction.destroy(USER_ID, recurringTransaction.id);
        }
        recurringTransaction = await RecurringTransaction.create(USER_ID, {
            accountId: account.id,
            type: 'type.card',
            label: 'Rent',
            amount: -500,
            dayOfMonth: 5,
            listOfMonths: 'all',
        });
    });

    after(async () => {
        // Destroying the access cascades the deletion of its account and recurring transactions;
        // destroying the other user cascades the deletion of all their data.
        await Access.destroy(USER_ID, access.id);
        await User.destroy(otherUserId);
    });

    async function callUpdate(body) {
        const req = makeReq({ userId: USER_ID, body, preloaded: { recurringTransaction } });
        const res = makeRes();
        await update(req, res);
        return res;
    }

    describe('update', () => {
        // The client sends the whole recurring transaction
        it('should accept the whole recurring transaction', async () => {
            const { id, accountId, type, amount, dayOfMonth, listOfMonths } = recurringTransaction;
            const res = await callUpdate({
                id,
                accountId,
                type,
                label: 'New rent',
                amount,
                dayOfMonth,
                listOfMonths,
            });

            assert.strictEqual(res.statusCode, 200);
            const updated = await RecurringTransaction.find(USER_ID, recurringTransaction.id);
            assert.strictEqual(updated.label, 'New rent');
        });

        it("should refuse to change the recurring transaction's userId", async () => {
            const res = await callUpdate({ label: 'New rent', userId: otherUserId });

            assert.strictEqual(res.statusCode, 400);
            const unchanged = await RecurringTransaction.find(USER_ID, recurringTransaction.id);
            assert.ok(unchanged);
            assert.strictEqual(unchanged.label, recurringTransaction.label);
            assert.strictEqual((await RecurringTransaction.all(otherUserId)).length, 0);
        });

        it("should refuse to change the recurring transaction's account", async () => {
            const res = await callUpdate({ label: 'New rent', accountId: otherAccount.id });

            assert.strictEqual(res.statusCode, 400);
            assert.strictEqual(
                res.body.message,
                "can't move a recurring transaction to another account"
            );
            const unchanged = await RecurringTransaction.find(USER_ID, recurringTransaction.id);
            assert.strictEqual(unchanged.accountId, account.id);
            assert.strictEqual(unchanged.label, recurringTransaction.label);
        });

        it("should refuse to change the recurring transaction's id", async () => {
            const res = await callUpdate({ id: recurringTransaction.id + 1000, label: 'New rent' });

            assert.strictEqual(res.statusCode, 400);
            const unchanged = await RecurringTransaction.find(USER_ID, recurringTransaction.id);
            assert.strictEqual(unchanged.label, recurringTransaction.label);
        });

        it('should refuse an invalid list of months', async () => {
            const res = await callUpdate({ listOfMonths: 'not-a-month' });

            assert.strictEqual(res.statusCode, 400);
            const unchanged = await RecurringTransaction.find(USER_ID, recurringTransaction.id);
            assert.strictEqual(unchanged.listOfMonths, recurringTransaction.listOfMonths);
        });
    });
});
