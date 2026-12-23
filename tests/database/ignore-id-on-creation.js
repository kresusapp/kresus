import assert from 'node:assert';

import {
    Access,
    AccessField,
    Account,
    Alert,
    Category,
    Transaction,
    TransactionRule,
    User,
    View,
} from '../../server/models';

// TypeORM's `save()` treats an entity with a defined `id` as an upsert rather than an insertion,
// looking the row up by that id only, regardless of its user id.
// If the id is not ignored, a user could overwrite another user's entity, and take ownership of
// it, by creating a new one with an existing id.
describe('Entity creators ignore a provided id', () => {
    let USER_ID = null;
    let account = null;

    let otherUserId = null;
    let otherAccess = null;
    let otherAccount = null;
    let otherTransaction = null;
    let otherCategory = null;
    let otherAlert = null;
    let otherRule = null;
    let otherView = null;

    before(async () => {
        // applyConfig must have already been called.
        USER_ID = process.kresus.defaultUser.id;

        const access = await Access.create(USER_ID, {
            vendorId: 'manual',
            fields: [
                { name: 'login', value: 'login' },
                { name: 'password', value: 'password' },
            ],
        });
        account = await Account.create(USER_ID, {
            accessId: access.id,
            vendorAccountId: 'ignore-id-on-creation-attacker',
            label: 'Attacker account',
            initialBalance: 0,
            importDate: new Date(),
            lastCheckDate: new Date(),
        });

        const otherUser = await User.create({ login: 'ignore-id-on-creation-victim' });
        otherUserId = otherUser.id;

        otherAccess = await Access.create(otherUserId, {
            vendorId: 'manual',
            fields: [
                { name: 'login', value: 'victim-login' },
                { name: 'password', value: 'victim-password' },
            ],
        });
        otherAccount = await Account.create(otherUserId, {
            accessId: otherAccess.id,
            vendorAccountId: 'ignore-id-on-creation-victim',
            label: 'Victim account',
            initialBalance: 0,
            importDate: new Date(),
            lastCheckDate: new Date(),
        });
        otherTransaction = await Transaction.create(otherUserId, {
            accountId: otherAccount.id,
            type: 'type.card',
            label: 'Victim transaction',
            rawLabel: 'victim transaction',
            date: new Date(),
            importDate: new Date(),
            amount: -42,
        });
        otherCategory = await Category.create(otherUserId, {
            label: 'Victim category',
            color: '#ffffff',
        });
        otherAlert = await Alert.create(otherUserId, {
            accountId: otherAccount.id,
            type: 'balance',
            limit: 100,
            order: 'lt',
        });
        otherRule = await TransactionRule.create(otherUserId, {
            position: 0,
            conditions: [{ type: 'label_matches_text', value: 'victim' }],
            actions: [{ type: 'categorize', categoryId: otherCategory.id }],
        });

        // Creating the account automatically created a view for it.
        const otherViews = await View.all(otherUserId);
        assert.strictEqual(otherViews.length, 1);
        otherView = otherViews[0];
        assert.strictEqual(otherView.accounts.length, 1);
    });

    after(async () => {
        // Destroying the users cascades the deletion of all their data.
        await Access.destroyAll(USER_ID);
        await Category.destroyAll(USER_ID);
        await TransactionRule.destroyAll(USER_ID);
        await User.destroy(otherUserId);
    });

    it('Transaction.create', async () => {
        const created = await Transaction.create(USER_ID, {
            id: otherTransaction.id,
            accountId: account.id,
            type: 'type.card',
            label: 'Attacker transaction',
            rawLabel: 'attacker transaction',
            date: new Date(),
            importDate: new Date(),
            amount: 1,
        });

        assert.notStrictEqual(created.id, otherTransaction.id);
        const victim = await Transaction.find(otherUserId, otherTransaction.id);
        assert.ok(victim);
        assert.strictEqual(victim.label, otherTransaction.label);
        assert.strictEqual(victim.amount, otherTransaction.amount);
        assert.strictEqual(victim.accountId, otherAccount.id);
    });

    it('Category.create', async () => {
        const created = await Category.create(USER_ID, {
            id: otherCategory.id,
            label: 'Attacker category',
            color: '#000000',
        });

        assert.notStrictEqual(created.id, otherCategory.id);
        const victim = await Category.find(otherUserId, otherCategory.id);
        assert.ok(victim);
        assert.strictEqual(victim.label, otherCategory.label);
    });

    it('Alert.create', async () => {
        const created = await Alert.create(USER_ID, {
            id: otherAlert.id,
            accountId: account.id,
            type: 'balance',
            limit: 1,
            order: 'gt',
        });

        assert.notStrictEqual(created.id, otherAlert.id);
        const victim = await Alert.find(otherUserId, otherAlert.id);
        assert.ok(victim);
        assert.strictEqual(victim.accountId, otherAccount.id);
        assert.strictEqual(victim.limit, otherAlert.limit);
    });

    it('Access.create, including its fields', async () => {
        const victimField = otherAccess.fields.find(f => f.name === 'login');
        assert.ok(victimField);

        const created = await Access.create(USER_ID, {
            id: otherAccess.id,
            vendorId: 'manual',
            fields: [
                { id: victimField.id, name: 'login', value: 'attacker-login' },
                { name: 'password', value: 'attacker-password' },
            ],
        });

        assert.notStrictEqual(created.id, otherAccess.id);
        const victim = await Access.find(otherUserId, otherAccess.id);
        assert.ok(victim);
        const victimLogin = victim.fields.find(f => f.name === 'login');
        assert.ok(victimLogin);
        assert.strictEqual(victimLogin.id, victimField.id);
        assert.strictEqual(victimLogin.value, victimField.value);

        const stillVictimField = await AccessField.find(otherUserId, victimField.id);
        assert.ok(stillVictimField);
    });

    it('TransactionRule.create, including its actions and conditions', async () => {
        const victimRules = await TransactionRule.allOrdered(otherUserId);
        assert.strictEqual(victimRules.length, 1);
        const [victimRule] = victimRules;

        const created = await TransactionRule.create(USER_ID, {
            id: otherRule.id,
            position: 0,
            conditions: [
                {
                    id: victimRule.conditions[0].id,
                    type: 'label_matches_text',
                    value: 'attacker',
                },
            ],
            actions: [{ id: victimRule.actions[0].id, type: 'categorize', categoryId: null }],
        });

        assert.notStrictEqual(created.id, otherRule.id);
        const [after] = await TransactionRule.allOrdered(otherUserId);
        assert.strictEqual(after.id, otherRule.id);
        assert.strictEqual(after.conditions.length, 1);
        assert.strictEqual(after.conditions[0].id, victimRule.conditions[0].id);
        assert.strictEqual(after.conditions[0].value, victimRule.conditions[0].value);
        assert.strictEqual(after.actions.length, 1);
        assert.strictEqual(after.actions[0].id, victimRule.actions[0].id);
        assert.strictEqual(after.actions[0].categoryId, otherCategory.id);
    });

    it('View.create, including its accounts', async () => {
        const created = await View.create(USER_ID, {
            id: otherView.id,
            label: 'Attacker view',
            createdByUser: true,
            accounts: [{ id: otherView.accounts[0].id, accountId: account.id }],
        });

        assert.notStrictEqual(created.id, otherView.id);
        assert.notStrictEqual(created.accounts[0].id, otherView.accounts[0].id);

        const victim = await View.find(otherUserId, otherView.id);
        assert.ok(victim);
        assert.strictEqual(victim.label, otherView.label);
        assert.strictEqual(victim.accounts.length, 1);
        assert.strictEqual(victim.accounts[0].id, otherView.accounts[0].id);
        assert.strictEqual(victim.accounts[0].accountId, otherAccount.id);

        await View.destroy(USER_ID, created.id);
    });

    it('View.update with accounts', async () => {
        const [ownView] = (await View.all(USER_ID)).filter(v => v.label === account.label);
        assert.ok(ownView);

        // Note: the victim's view account was not modified by the previous test.
        await View.update(USER_ID, ownView.id, {
            accounts: [{ id: otherView.accounts[0].id, accountId: account.id }],
        });

        const victim = await View.find(otherUserId, otherView.id);
        assert.ok(victim);
        assert.strictEqual(victim.accounts.length, 1);
        assert.strictEqual(victim.accounts[0].id, otherView.accounts[0].id);
        assert.strictEqual(victim.accounts[0].accountId, otherAccount.id);
    });
});
