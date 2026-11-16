import assert from 'node:assert';

import { importData } from '../../server/controllers/all';
import {
    getDuplicates,
    getIgnoredDuplicates,
    getAccountViewDuplicates,
    getAccountViewIgnoredDuplicates,
    getCurrencyViewDuplicates,
    getCurrencyViewIgnoredDuplicates,
    ignoreDuplicate,
    unignoreDuplicate,
} from '../../server/controllers/duplicates';
import {
    Access,
    Account,
    DuplicatesIgnored,
    Setting,
    Transaction,
    User,
    View,
} from '../../server/models';
import {
    DEFAULT_CURRENCY,
    DUPLICATE_IGNORE_DIFFERENT_CUSTOM_FIELDS,
    DUPLICATE_THRESHOLD,
} from '../../shared/settings';

import { makeReq, makeRes } from './helpers';

async function cleanAll(userId) {
    await DuplicatesIgnored.destroyAll(userId);
    await Access.destroyAll(userId);
    await Account.destroyAll(userId);
    await Transaction.destroyAll(userId);
    await View.destroyAll(userId);
}

let USER_ID = null;
before(async () => {
    // Reload the USER_ID from the database, since process.kresus.defaultUser.id which
    // might have been clobbered by another test.
    const users = await User.all();
    if (!users.length) {
        throw new Error('user should have been created!');
    }
    USER_ID = users[0].id;
    if (typeof USER_ID !== 'number') {
        throw new Error('missing user id in test.');
    }

    // Other test suites share the database, so don't rely on the defaults being untouched.
    await Setting.updateByKey(USER_ID, DEFAULT_CURRENCY, 'EUR');
    await Setting.updateByKey(USER_ID, DUPLICATE_THRESHOLD, '24');
    await Setting.updateByKey(USER_ID, DUPLICATE_IGNORE_DIFFERENT_CUSTOM_FIELDS, 'true');
});

function makeTransaction(accountId, label, amount, date) {
    return {
        accountId,
        type: 'type.card',
        label,
        rawLabel: label,
        amount,
        date: new Date(date),
        importDate: new Date(date),
    };
}

// importData mutates the world it is given (it reassigns ids, parses dates…), so build a
// fresh one for every test.
function makeWorld() {
    return {
        accesses: [
            {
                id: 0,
                vendorId: 'manual',
                login: 'whatever-manual-acc--does-not-care',
                customLabel: 'Manual access',
            },
        ],

        accounts: [
            {
                id: 0,
                accessId: 0,
                vendorAccountId: 'manualaccount-checking',
                type: 'account-type.checking',
                initialBalance: 0,
                label: 'Compte Courant',
                currency: 'EUR',
                importDate: new Date('2019-01-01T00:00:00.000Z'),
            },
            {
                id: 2,
                accessId: 0,
                vendorAccountId: 'manualaccount-savings',
                type: 'account-type.savings',
                initialBalance: 0,
                label: 'Livret A',
                currency: 'EUR',
                importDate: new Date('2019-01-01T00:00:00.000Z'),
            },
            {
                id: 1,
                accessId: 0,
                vendorAccountId: 'manualaccount-dollars',
                type: 'account-type.checking',
                initialBalance: 0,
                label: 'Dollar account',
                currency: 'USD',
                importDate: new Date('2019-01-01T00:00:00.000Z'),
            },
        ],

        transactions: [
            // A pair of duplicates, one day apart, on each account.
            makeTransaction(0, 'Loyer', -300, '2020-05-04T00:00:00.000Z'),
            makeTransaction(0, 'Loyer', -300, '2020-05-05T00:00:00.000Z'),
            makeTransaction(1, 'Groceries', -42, '2020-06-10T00:00:00.000Z'),
            makeTransaction(1, 'Groceries', -42, '2020-06-11T00:00:00.000Z'),
            makeTransaction(2, 'Virement', 100, '2020-07-01T00:00:00.000Z'),
            makeTransaction(2, 'Virement', 100, '2020-07-02T00:00:00.000Z'),
            // Not a duplicate of anything.
            makeTransaction(0, 'Salaire', 2000, '2020-05-01T00:00:00.000Z'),
            // Same amount as the "Loyer" pair, but far too far apart in time to be a duplicate.
            makeTransaction(0, 'Loyer', -300, '2020-01-01T00:00:00.000Z'),
        ],

        views: [],
    };
}

function sortedPair(a, b) {
    return [a, b].sort((x, y) => x - y);
}

// Normalizes a list of duplicates by account (ids in each pair sorted, entries sorted by
// account) so that it can be compared regardless of order.
function normalize(duplicatesByAccount) {
    return duplicatesByAccount
        .map(({ accountId, duplicates }) => ({
            accountId,
            duplicates: duplicates.map(([a, b]) => sortedPair(a, b)).sort((x, y) => x[0] - y[0]),
        }))
        .sort((x, y) => x.accountId - y.accountId);
}

describe('duplicates controller', () => {
    let euroAccount = null;
    let savingsAccount = null;
    let dollarAccount = null;
    let euroPair = null;
    let savingsPair = null;
    let dollarPair = null;
    let salary = null;

    beforeEach(async () => {
        await cleanAll(USER_ID);
        await importData(USER_ID, makeWorld());

        const accounts = await Account.all(USER_ID);
        euroAccount = accounts.find(a => a.label === 'Compte Courant');
        savingsAccount = accounts.find(a => a.label === 'Livret A');
        dollarAccount = accounts.find(a => a.label === 'Dollar account');
        assert.ok(
            euroAccount && savingsAccount && dollarAccount,
            'fixtures should have been imported'
        );

        const euroTransactions = await Transaction.byAccount(USER_ID, euroAccount.id);
        euroPair = euroTransactions.filter(
            t => t.label === 'Loyer' && t.date >= new Date('2020-05-01T00:00:00.000Z')
        );
        salary = euroTransactions.find(t => t.label === 'Salaire');
        savingsPair = await Transaction.byAccount(USER_ID, savingsAccount.id);
        dollarPair = await Transaction.byAccount(USER_ID, dollarAccount.id);

        assert.strictEqual(euroPair.length, 2);
        assert.strictEqual(savingsPair.length, 2);
        assert.strictEqual(dollarPair.length, 2);
        assert.ok(salary);
    });

    after(async () => {
        await cleanAll(USER_ID);
    });

    async function callEndpoint(controller, { body, params } = {}) {
        const req = makeReq({ userId: USER_ID, body, params });
        const res = makeRes();
        await controller(req, res);
        return res;
    }

    const euroPairIds = () => sortedPair(euroPair[0].id, euroPair[1].id);
    const savingsPairIds = () => sortedPair(savingsPair[0].id, savingsPair[1].id);
    const dollarPairIds = () => sortedPair(dollarPair[0].id, dollarPair[1].id);

    // The expected duplicates of the given accounts, normalized.
    const expected = (...entries) =>
        entries
            .map(([account, pairIds]) => ({
                accountId: account.id,
                duplicates: [pairIds()],
            }))
            .sort((x, y) => x.accountId - y.accountId);

    async function createView(label, accountIds) {
        return await View.create(USER_ID, {
            label,
            createdByUser: true,
            accounts: accountIds.map(accountId => ({ accountId })),
        });
    }

    async function ignore(pair) {
        await DuplicatesIgnored.create(USER_ID, pair[0].id, pair[1].id);
    }

    describe('getDuplicates', () => {
        it('should list the duplicates of all the accounts', async () => {
            const res = await callEndpoint(getDuplicates);

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(
                normalize(res.body.new),
                expected(
                    [euroAccount, euroPairIds],
                    [savingsAccount, savingsPairIds],
                    [dollarAccount, dollarPairIds]
                )
            );
            assert.deepStrictEqual(res.body.ignored, []);
        });

        it('should move the ignored pairs from the new list to the ignored list', async () => {
            await ignore(euroPair);

            const res = await callEndpoint(getDuplicates);

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(
                normalize(res.body.new),
                expected([savingsAccount, savingsPairIds], [dollarAccount, dollarPairIds])
            );
            assert.deepStrictEqual(
                normalize(res.body.ignored),
                expected([euroAccount, euroPairIds])
            );
        });

        it('should not list an account without duplicates', async () => {
            await ignore(euroPair);
            await ignore(savingsPair);
            await ignore(dollarPair);

            const res = await callEndpoint(getDuplicates);

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(res.body.new, []);
            assert.strictEqual(res.body.ignored.length, 3);
        });
    });

    describe('getAccountViewDuplicates', () => {
        it("should only list the duplicates of the view's accounts", async () => {
            const view = await createView('Euro view', [euroAccount.id]);

            const res = await callEndpoint(getAccountViewDuplicates, {
                params: { viewId: `${view.id}` },
            });

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(normalize(res.body.new), expected([euroAccount, euroPairIds]));
            assert.deepStrictEqual(res.body.ignored, []);
        });

        it("should only list the ignored pairs of the view's accounts", async () => {
            await ignore(euroPair);
            await ignore(dollarPair);
            const view = await createView('Dollar view', [dollarAccount.id]);

            const res = await callEndpoint(getAccountViewDuplicates, {
                params: { viewId: `${view.id}` },
            });

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(res.body.new, []);
            assert.deepStrictEqual(
                normalize(res.body.ignored),
                expected([dollarAccount, dollarPairIds])
            );
        });

        it('should list the duplicates of all the accounts of a multi-account view', async () => {
            await ignore(savingsPair);
            await ignore(dollarPair);
            const view = await createView('Euro view', [euroAccount.id, savingsAccount.id]);

            const res = await callEndpoint(getAccountViewDuplicates, {
                params: { viewId: `${view.id}` },
            });

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(normalize(res.body.new), expected([euroAccount, euroPairIds]));
            assert.deepStrictEqual(
                normalize(res.body.ignored),
                expected([savingsAccount, savingsPairIds])
            );
        });

        it('should refuse an invalid view identifier', async () => {
            for (const viewId of ['notaview', 'abc', '999999']) {
                const res = await callEndpoint(getAccountViewDuplicates, {
                    params: { viewId },
                });
                assert.strictEqual(res.statusCode, 400, `${viewId} should be refused`);
            }

            const res = await callEndpoint(getAccountViewDuplicates);
            assert.strictEqual(res.statusCode, 400);
        });
    });

    describe('getCurrencyViewDuplicates', () => {
        it('should only list the duplicates of the accounts using a currency', async () => {
            await ignore(euroPair);

            const usd = await callEndpoint(getCurrencyViewDuplicates, {
                params: { currencyCode: 'USD' },
            });
            assert.strictEqual(usd.statusCode, 200);
            assert.deepStrictEqual(
                normalize(usd.body.new),
                expected([dollarAccount, dollarPairIds])
            );
            assert.deepStrictEqual(usd.body.ignored, []);

            const eur = await callEndpoint(getCurrencyViewDuplicates, {
                params: { currencyCode: 'EUR' },
            });
            assert.strictEqual(eur.statusCode, 200);
            assert.deepStrictEqual(
                normalize(eur.body.new),
                expected([savingsAccount, savingsPairIds])
            );
            assert.deepStrictEqual(
                normalize(eur.body.ignored),
                expected([euroAccount, euroPairIds])
            );
        });

        it('should return nothing for a currency no account uses', async () => {
            await ignore(euroPair);

            const res = await callEndpoint(getCurrencyViewDuplicates, {
                params: { currencyCode: 'JPY' },
            });

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(res.body, { new: [], ignored: [] });
        });

        it('should refuse an invalid currency code', async () => {
            for (const currencyCode of ['EURO', 'eur', 'US', '123']) {
                const res = await callEndpoint(getCurrencyViewDuplicates, {
                    params: { currencyCode },
                });
                assert.strictEqual(res.statusCode, 400, `${currencyCode} should be refused`);
            }

            const res = await callEndpoint(getCurrencyViewDuplicates);
            assert.strictEqual(res.statusCode, 400);
        });
    });

    describe('getIgnoredDuplicates', () => {
        it('should return an empty list when nothing is ignored', async () => {
            const res = await callEndpoint(getIgnoredDuplicates);

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(res.body, []);
        });

        it('should list the ignored pairs grouped by account', async () => {
            await ignore(euroPair);
            await ignore(dollarPair);

            const res = await callEndpoint(getIgnoredDuplicates);

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(
                normalize(res.body),
                expected([euroAccount, euroPairIds], [dollarAccount, dollarPairIds])
            );
        });
    });

    describe('getAccountViewIgnoredDuplicates', () => {
        beforeEach(async () => {
            await ignore(euroPair);
            await ignore(savingsPair);
            await ignore(dollarPair);
        });

        it("should only list the ignored pairs of the view's accounts", async () => {
            const view = await createView('Checking view', [euroAccount.id]);

            const res = await callEndpoint(getAccountViewIgnoredDuplicates, {
                params: { viewId: `${view.id}` },
            });

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(normalize(res.body), expected([euroAccount, euroPairIds]));
        });

        it('should list the ignored pairs of all the accounts of a multi-account view', async () => {
            const view = await createView('Euro view', [euroAccount.id, savingsAccount.id]);

            const res = await callEndpoint(getAccountViewIgnoredDuplicates, {
                params: { viewId: `${view.id}` },
            });

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(
                normalize(res.body),
                expected([euroAccount, euroPairIds], [savingsAccount, savingsPairIds])
            );
        });

        it('should return an empty list for a view without ignored pairs', async () => {
            await DuplicatesIgnored.destroyAll(USER_ID);
            const view = await createView('Euro view', [euroAccount.id, savingsAccount.id]);

            const res = await callEndpoint(getAccountViewIgnoredDuplicates, {
                params: { viewId: `${view.id}` },
            });

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(res.body, []);
        });

        it('should refuse an invalid view identifier', async () => {
            for (const viewId of ['notaview', 'abc', '999999']) {
                const res = await callEndpoint(getAccountViewIgnoredDuplicates, {
                    params: { viewId },
                });
                assert.strictEqual(res.statusCode, 400, `${viewId} should be refused`);
            }

            const res = await callEndpoint(getAccountViewIgnoredDuplicates);
            assert.strictEqual(res.statusCode, 400);
        });
    });

    describe('getCurrencyViewIgnoredDuplicates', () => {
        beforeEach(async () => {
            await ignore(euroPair);
            await ignore(savingsPair);
            await ignore(dollarPair);
        });

        it('should only list the ignored pairs of the accounts using a currency', async () => {
            const eur = await callEndpoint(getCurrencyViewIgnoredDuplicates, {
                params: { currencyCode: 'EUR' },
            });
            assert.strictEqual(eur.statusCode, 200);
            assert.deepStrictEqual(
                normalize(eur.body),
                expected([euroAccount, euroPairIds], [savingsAccount, savingsPairIds])
            );

            const usd = await callEndpoint(getCurrencyViewIgnoredDuplicates, {
                params: { currencyCode: 'USD' },
            });
            assert.strictEqual(usd.statusCode, 200);
            assert.deepStrictEqual(normalize(usd.body), expected([dollarAccount, dollarPairIds]));
        });

        it('should return an empty list for a currency no account uses', async () => {
            const res = await callEndpoint(getCurrencyViewIgnoredDuplicates, {
                params: { currencyCode: 'JPY' },
            });

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(res.body, []);
        });

        it('should refuse an invalid currency code', async () => {
            for (const currencyCode of ['EURO', 'eur', 'US', '123']) {
                const res = await callEndpoint(getCurrencyViewIgnoredDuplicates, {
                    params: { currencyCode },
                });
                assert.strictEqual(res.statusCode, 400, `${currencyCode} should be refused`);
            }

            const res = await callEndpoint(getCurrencyViewIgnoredDuplicates);
            assert.strictEqual(res.statusCode, 400);
        });
    });

    describe('ignoreDuplicate', () => {
        it('should ignore a pair of transactions', async () => {
            const res = await callEndpoint(ignoreDuplicate, {
                body: {
                    transactionId: euroPair[0].id,
                    otherTransactionId: euroPair[1].id,
                },
            });

            assert.strictEqual(res.statusCode, 201);

            const all = await DuplicatesIgnored.all(USER_ID);
            assert.strictEqual(all.length, 1);
            assert.deepStrictEqual(
                [all[0].transactionId, all[0].otherTransactionId],
                euroPairIds()
            );
        });

        it('should not store the same pair twice, whatever the order of the ids', async () => {
            await callEndpoint(ignoreDuplicate, {
                body: {
                    transactionId: euroPair[0].id,
                    otherTransactionId: euroPair[1].id,
                },
            });
            const res = await callEndpoint(ignoreDuplicate, {
                body: {
                    transactionId: euroPair[1].id,
                    otherTransactionId: euroPair[0].id,
                },
            });

            assert.strictEqual(res.statusCode, 201);
            assert.strictEqual((await DuplicatesIgnored.all(USER_ID)).length, 1);
        });

        it('should refuse missing or invalid transaction ids', async () => {
            for (const body of [
                undefined,
                {},
                { transactionId: euroPair[0].id },
                {
                    transactionId: `${euroPair[0].id}`,
                    otherTransactionId: euroPair[1].id,
                },
            ]) {
                const res = await callEndpoint(ignoreDuplicate, { body });
                assert.strictEqual(res.statusCode, 400, `${JSON.stringify(body)} should fail`);
            }

            assert.strictEqual((await DuplicatesIgnored.all(USER_ID)).length, 0);
        });

        it('should refuse a transaction being its own duplicate', async () => {
            const res = await callEndpoint(ignoreDuplicate, {
                body: {
                    transactionId: euroPair[0].id,
                    otherTransactionId: euroPair[0].id,
                },
            });

            assert.strictEqual(res.statusCode, 400);
            assert.strictEqual(res.body.message, 'a transaction cannot be a duplicate of itself');
        });

        it('should refuse an unknown transaction', async () => {
            const highestKnownId = Math.max(
                ...euroPair.map(t => t.id),
                ...dollarPair.map(t => t.id)
            );

            const res = await callEndpoint(ignoreDuplicate, {
                body: {
                    transactionId: euroPair[0].id,
                    otherTransactionId: highestKnownId + 1000,
                },
            });

            assert.strictEqual(res.statusCode, 404);
            assert.strictEqual((await DuplicatesIgnored.all(USER_ID)).length, 0);
        });

        it('should refuse two transactions of different accounts', async () => {
            const res = await callEndpoint(ignoreDuplicate, {
                body: {
                    transactionId: euroPair[0].id,
                    otherTransactionId: dollarPair[0].id,
                },
            });

            assert.strictEqual(res.statusCode, 400);
            assert.strictEqual((await DuplicatesIgnored.all(USER_ID)).length, 0);
        });
    });

    describe('unignoreDuplicate', () => {
        it('should un-ignore a pair and report it as a duplicate again', async () => {
            await ignore(euroPair);

            const res = await callEndpoint(unignoreDuplicate, {
                body: {
                    transactionId: euroPair[1].id,
                    otherTransactionId: euroPair[0].id,
                },
            });

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(res.body, { isDuplicate: true });
            assert.strictEqual((await DuplicatesIgnored.all(USER_ID)).length, 0);
        });

        it('should unignore a pair which is not a duplicate anymore', async () => {
            // The salary isn't a duplicate of the rent, but can still have been ignored.
            await DuplicatesIgnored.create(USER_ID, salary.id, euroPair[0].id);

            const res = await callEndpoint(unignoreDuplicate, {
                body: { transactionId: salary.id, otherTransactionId: euroPair[0].id },
            });

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(res.body, { isDuplicate: false });
            assert.strictEqual((await DuplicatesIgnored.all(USER_ID)).length, 0);
        });

        it('should report a pair which was not ignored as not being a duplicate', async () => {
            const res = await callEndpoint(unignoreDuplicate, {
                body: {
                    transactionId: euroPair[0].id,
                    otherTransactionId: euroPair[1].id,
                },
            });

            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(res.body, { isDuplicate: false });
        });

        it('should only un-ignore the given pair', async () => {
            await ignore(euroPair);
            await ignore(dollarPair);

            await callEndpoint(unignoreDuplicate, {
                body: {
                    transactionId: euroPair[0].id,
                    otherTransactionId: euroPair[1].id,
                },
            });

            const all = await DuplicatesIgnored.all(USER_ID);
            assert.strictEqual(all.length, 1);
            assert.deepStrictEqual(
                [all[0].transactionId, all[0].otherTransactionId],
                dollarPairIds()
            );
        });

        it('should validate the pair the same way as ignoreDuplicate', async () => {
            await ignore(euroPair);

            const invalid = await callEndpoint(unignoreDuplicate, { body: {} });
            assert.strictEqual(invalid.statusCode, 400);

            const itself = await callEndpoint(unignoreDuplicate, {
                body: {
                    transactionId: euroPair[0].id,
                    otherTransactionId: euroPair[0].id,
                },
            });
            assert.strictEqual(itself.statusCode, 400);

            const differentAccounts = await callEndpoint(unignoreDuplicate, {
                body: {
                    transactionId: euroPair[0].id,
                    otherTransactionId: dollarPair[0].id,
                },
            });
            assert.strictEqual(differentAccounts.statusCode, 400);

            assert.strictEqual((await DuplicatesIgnored.all(USER_ID)).length, 1);
        });
    });
});
