import assert from 'node:assert';

import { Access, Account, Budget, Category, User } from '../../server/models';
import { RemoveDuplicateBudgets1608817776804 as BudgetsDuplicatesRemoval } from '../../server/models/migrations/7';
import { UniqueBudget1608817798703 as BudgetsConstraintMigration } from '../../server/models/migrations/8';
import { AddViews1734262035140 as AddViewsMigration } from '../../server/models/migrations/23';
import { AddIsAdminInUser1741675783114 as AddIsAdminUser } from '../../server/models/migrations/24';
import { AddViewIdInBudget1737381056464 as AddViewIdInBudgetMigration } from '../../server/models/migrations/25';
import { MoveLoginPasswordToFields1756391927839 as MoveLoginPasswordToFields } from '../../server/models/migrations/27';
import { ResetImportedManualAccountsBalance1787995963164 as ResetImportedManualAccountsBalance } from '../../server/models/migrations/29';

import { checkObjectIsSubsetOf } from '../helpers';

async function cleanAll(userId) {
    await Budget.destroyAll(userId);
    await Category.destroyAll(userId);
}

describe('migrations', () => {
    let USER_ID = null;
    before(async () => {
        // Reload the USER_ID from the database, since process.kresus.defaultUser.id which
        // might have been clobbered by another test.
        // TODO: this is bad for testing and we should fix this properly later.
        const users = await User.all();
        if (!users.length) {
            throw new Error('user should have been created!');
        }
        USER_ID = users[0].id;
        if (typeof USER_ID !== 'number') {
            throw new Error('missing user id in test.');
        }

        await cleanAll(USER_ID);
    });

    // Run before test on migration 8 since they both touch unique constraints.
    it('reverting migration 25 should remove unique constraint properly', async () => {
        const connection = Budget.repo().manager.connection;
        const queryRunner = connection.createQueryRunner();

        let table = await queryRunner.getTable('budget');
        assert.strictEqual(table.uniques.length, 1);
        assert.ok(table.uniques[0].columnNames.includes('viewId'));

        // There is a unique constraint but the columnNames do not include 'viewId' anymore.
        const constraintMigration = new AddViewIdInBudgetMigration();
        await constraintMigration.down(queryRunner);

        table = await queryRunner.getTable('budget');
        assert.strictEqual(table.uniques.length, 1);
        assert.ok(!table.uniques[0].columnNames.includes('viewId'));
    });

    // Run before test on migration 7 (we need the unique constraint removed before faking duplicates).
    it('reverting migration 8 should remove unique constraint properly', async () => {
        const connection = Budget.repo().manager.connection;
        const queryRunner = connection.createQueryRunner();

        let table = await queryRunner.getTable('budget');
        assert.strictEqual(table.uniques.length, 1);

        const constraintMigration = new BudgetsConstraintMigration();
        await constraintMigration.down(queryRunner);

        table = await queryRunner.getTable('budget');
        assert.strictEqual(table.uniques.length, 0);
    });

    it('should run migration 7 (removing budgets duplicates) properly', async () => {
        // First create the associated category
        const category = await Category.create(USER_ID, {
            label: 'Dummy category',
            color: '#1b9d68',
        });
        const allCategories = await Category.all(USER_ID);
        assert.strictEqual(allCategories.length, 1);

        // Then an account, that will create an associated view, mandatory since migration 24.
        const someAccess = await Access.create(USER_ID, {
            vendorId: 'whatever',
            fields: [
                { name: 'login', value: 'login' },
                { name: 'password', value: 'whatever' },
            ],
        });

        await Account.create(USER_ID, {
            accessId: someAccess.id,
            vendorAccountId: 111111,
            label: 'Some account',
            initialBalance: 0,
            importDate: new Date(),
            lastCheckDate: 0,
        });

        // Drop migration 25 'viewId' column & migration 8 unique constraint first.
        const connection = Budget.repo().manager.connection;
        const queryRunner = connection.createQueryRunner();

        const migration25ConstraintMigration = new AddViewIdInBudgetMigration();
        try {
            await migration25ConstraintMigration.down(queryRunner);
        } catch (ignore) {}

        const migration8ConstraintMigration = new BudgetsConstraintMigration();
        await migration8ConstraintMigration.down(queryRunner);

        // Then create budgets duplicates
        // We can't use `Budget.create` due to migration 25 adding the viewId column, which is still
        // unknown at this point, but present in the model file.
        await queryRunner.manager.query(`INSERT INTO budget(userId, year, month, categoryId) VALUES
            (${USER_ID}, 2021, 4, ${category.id}),
            (${USER_ID}, 2021, 4, ${category.id})
        `);

        let allBudgets = await queryRunner.manager.find(Budget, {
            select: { id: true },
            where: {
                userId: USER_ID,
            },
        });
        assert.strictEqual(allBudgets.length, 2);

        // Then run the migration
        const duplicatesRemoval = new BudgetsDuplicatesRemoval();
        await duplicatesRemoval.up(queryRunner);

        // Restore the constraints
        await migration8ConstraintMigration.up(queryRunner);

        allBudgets = await queryRunner.manager.find(Budget, {
            select: { id: true },
            where: {
                userId: USER_ID,
            },
        });
        assert.strictEqual(allBudgets.length, 1);

        // Restore migration 25 now…
        const table = await queryRunner.getTable('budget');
        if (table && !table.columns.some(c => c.name === 'viewId')) {
            await migration25ConstraintMigration.up(queryRunner);
        }
    });

    it('should run migration 23 and create views for existing accounts', async () => {
        const connection = Account.repo().manager.connection;
        const queryRunner = connection.createQueryRunner();

        // Clean up tables if needed
        await queryRunner.query('DELETE FROM "view-accounts"');
        await queryRunner.query('DELETE FROM "view"');

        // Create an account to ensure at least one exists
        const someAccess = await Access.create(USER_ID, {
            login: 'login',
            password: 'password',
            vendorId: 'whatever',
        });

        const account = await Account.create(USER_ID, {
            accessId: someAccess.id,
            vendorAccountId: 123456,
            label: 'Test account',
            initialBalance: 0,
            importDate: new Date(),
            lastCheckDate: 0,
        });

        // Run migration 23
        const migration = new AddViewsMigration();

        // Revert it first
        await migration.down(queryRunner);

        // Then apply it again
        await migration.up(queryRunner);

        // Check that at least one view exists
        const views = await queryRunner.query('SELECT * FROM "view" WHERE "userId" = ?', [USER_ID]);
        assert.ok(views.length > 0);

        // Check that the view-accounts link exists
        const viewAccounts = await queryRunner.query(
            'SELECT * FROM "view-accounts" WHERE "accountId" = ?',
            [account.id]
        );
        assert.ok(viewAccounts.length > 0);
    });

    it('should run migration 24 (adding isAdmin field to user model & set current users as admin) properly', async () => {
        let allUsers = await User.all();
        assert.strictEqual(allUsers.length, 1);

        // Drop unique constraint first
        const connection = User.repo().manager.connection;
        const queryRunner = connection.createQueryRunner();

        // Revert it first
        const newColMigration = new AddIsAdminUser();
        await newColMigration.down(queryRunner);

        // Then apply it again
        await newColMigration.up(queryRunner);

        allUsers = await User.all();
        assert.strictEqual(allUsers.length, 1);
    });

    it('should run migration 25 and guess the best account on which to migrate budgets', async () => {
        const connection = User.repo().manager.connection;
        const queryRunner = connection.createQueryRunner();

        const someAccess = await Access.create(USER_ID, {
            vendorId: 'whatever',
            fields: [
                { name: 'login', value: 'login' },
                { name: 'password', value: 'password' },
            ],
        });

        // First with account but none of type 'account-type.savings'.
        const savingAccount = await Account.create(USER_ID, {
            accessId: someAccess.id,
            vendorAccountId: 111111,
            label: 'Some saving account',
            initialBalance: 0,
            importDate: new Date(),
            lastCheckDate: 0,
            type: 'account-type.savings',
        });

        await Account.create(USER_ID, {
            accessId: someAccess.id,
            vendorAccountId: 222222,
            label: 'Some card account',
            initialBalance: 0,
            importDate: new Date(),
            lastCheckDate: 0,
            type: 'account-type.card',
        });

        let bestGuessAccountId = await AddViewIdInBudgetMigration.guessDefaultAccount(
            queryRunner,
            USER_ID
        );

        // Should return the first account.
        assert.strictEqual(bestGuessAccountId, savingAccount.id);

        // Now create a checking account
        const checkingAccount = await Account.create(USER_ID, {
            accessId: someAccess.id,
            vendorAccountId: 333333,
            label: 'Some checking account',
            initialBalance: 0,
            importDate: new Date(),
            lastCheckDate: 0,
            type: 'account-type.checking',
        });

        bestGuessAccountId = await AddViewIdInBudgetMigration.guessDefaultAccount(
            queryRunner,
            USER_ID
        );

        assert.strictEqual(bestGuessAccountId, checkingAccount.id);
    });

    it('should run migration 25 without throwing where there are no accounts', async () => {
        await Access.destroyAll(USER_ID);

        const connection = User.repo().manager.connection;
        const queryRunner = connection.createQueryRunner();

        const bestGuessId = await AddViewIdInBudgetMigration.guessDefaultAccount(
            queryRunner,
            USER_ID
        );

        assert.strictEqual(bestGuessId, -1);
    });

    describe('should run migration 27', async () => {
        beforeEach(async () => {
            const connection = User.repo().manager.connection;
            const queryRunner = connection.createQueryRunner();

            await queryRunner.query('DELETE FROM access_fields');
            await queryRunner.query('DELETE FROM access');
        });

        it('and move login & password fields to access fields on "up"', async () => {
            const connection = User.repo().manager.connection;
            const queryRunner = connection.createQueryRunner();
            const migration = new MoveLoginPasswordToFields();

            // First migrate down to allow login/password properties in access table.
            await migration.down(queryRunner);

            // Insert test data
            const createdAccessId = await queryRunner.query(
                `INSERT INTO access (userId, vendorId, login, password) VALUES (${USER_ID}, 'fakeVendorId', 'foo', 'bar')`
            );

            if (typeof createdAccessId !== 'number') {
                throw new Error('createdAccessId should be a number (in SQLite)');
            }

            // Create an account
            await queryRunner.query(
                `INSERT INTO account (userId, accessId, vendorAccountId, type, importDate, initialBalance, lastCheckDate, label, excludeFromBalance, isOrphan, gracePeriod) VALUES
                (${USER_ID}, ${createdAccessId}, 'fakeAccountVendorId', 'account-type.unknown', '2015-11-20 07:42:39', 0, 0, 'Some label', 0, false, 0)`
            );

            await migration.up(queryRunner);

            // Check access_field
            const fields = await queryRunner.query(
                `SELECT name, value FROM access_fields WHERE accessId = ${createdAccessId}`
            );
            assert.strictEqual(fields.length, 2);
            assert.ok(fields.some(f => f.name === 'login' && f.value === 'foo'));
            assert.ok(fields.some(f => f.name === 'password' && f.value === 'bar'));

            // Check columns are dropped
            const table = await queryRunner.getTable('access');
            const columnNames = table.columns.map(c => c.name);
            assert.ok(!columnNames.includes('login'));
            assert.ok(!columnNames.includes('password'));

            // Check accounts still exist (sqlite drops tables when altering them, deleting data
            // by cascade)
            const accounts = await queryRunner.query('SELECT * FROM account');
            assert.strictEqual(accounts.length, 1);
        });

        it('and restore login and password from access_fields on "down"', async () => {
            const connection = User.repo().manager.connection;
            const queryRunner = connection.createQueryRunner();
            const migration = new MoveLoginPasswordToFields();

            // Prepare access and access_field
            await queryRunner.query(
                `INSERT INTO access (id, userId, vendorId) VALUES (2, ${USER_ID}, 'fakeVendorId')`
            );
            await queryRunner.query(
                `INSERT INTO access_fields (accessId, userId, name, value) VALUES (2, ${USER_ID}, 'login', 'baz'), (2, ${USER_ID}, 'password', 'qux')`
            );

            await migration.down(queryRunner);

            // Check access table
            const access = await queryRunner.query(
                'SELECT login, password FROM access WHERE id = 2'
            );
            assert.strictEqual(access.length, 1);
            assert.ok(checkObjectIsSubsetOf({ login: 'baz', password: 'qux' }, access[0]));

            // Check fields are deleted
            const fields = await queryRunner.query(
                'SELECT * FROM access_fields WHERE accessId = 2'
            );
            assert.strictEqual(fields.length, 0);
        });
    });

    describe('should run migration 29', async () => {
        // Exports made before this was fixed contained the computed balance of the manual accounts,
        // and importing them back saved it as if it were a real balance.
        async function makeAccountWithBalance(vendorId, vendorAccountId, balance) {
            const access = await Access.create(USER_ID, {
                login: `login-${vendorAccountId}`,
                password: 'password',
                vendorId,
            });

            return await Account.create(USER_ID, {
                accessId: access.id,
                vendorAccountId,
                label: 'Whatever',
                initialBalance: 0,
                balance,
                importDate: new Date(),
                lastCheckDate: new Date(),
            });
        }

        beforeEach(async () => {
            await Access.destroyAll(USER_ID);
        });

        it('and reset the balance of the manual & demo accounts', async () => {
            const manual = await makeAccountWithBalance('manual', 'migration29-manual', 1234);
            const demo = await makeAccountWithBalance('demo', 'migration29-demo', 4321);
            const polled = await makeAccountWithBalance('fakewoobbank', 'migration29-woob', 500);

            const connection = User.repo().manager.connection;
            const queryRunner = connection.createQueryRunner();
            await new ResetImportedManualAccountsBalance().up(queryRunner);

            const balanceOf = async id =>
                (await Account.repo().findOneBy({ userId: USER_ID, id })).balance;

            assert.strictEqual(await balanceOf(manual.id), null);
            assert.strictEqual(await balanceOf(demo.id), null);

            // Accounts whose balance actually comes from the provider are left alone.
            assert.strictEqual(await balanceOf(polled.id), 500);
        });
    });
});
