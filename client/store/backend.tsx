import type { DeepPartial } from 'typeorm';
import type { BatchRequest, BatchResponse } from '../../shared/api/batch';
import DefaultSettings from '../../shared/default-settings';
import { DEFAULT_ACCOUNT_ID } from '../../shared/settings';
import { hasForbiddenField, hasForbiddenOrMissingField } from '../../shared/validators';
import { translate as $t, assert } from '../helpers';
import type {
    Access,
    AccessCustomField,
    Account,
    Alert,
    Budget,
    Category,
    PartialTransaction,
    RecurringTransaction,
    Rule,
} from '../models';
import type { FinishUserActionFields } from './banks';
import type { ServerView } from './views';

class Request {
    url: string;
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' | null = null;
    contentType: string | null = null;
    bodyContent: string | null = null;
    extraOptions: Record<string, string> | null = null;

    constructor(url: string) {
        assert(!url.startsWith('/'), 'URL should not begin with a slash');
        this.url = url;
    }
    put() {
        assert(this.method === null, 'method redefined');
        this.method = 'PUT';
        return this;
    }
    delete() {
        assert(this.method === null, 'method redefined');
        this.method = 'DELETE';
        return this;
    }
    post() {
        assert(this.method === null, 'method redefined');
        this.method = 'POST';
        return this;
    }
    json(record: Record<string, any>) {
        assert(this.contentType === null, 'content type redefined');
        assert(this.bodyContent === null, 'body redefined');
        this.contentType = 'application/json';
        this.bodyContent = JSON.stringify(record);
        return this;
    }
    text(textContent: string) {
        assert(this.contentType === null, 'content type redefined');
        assert(this.bodyContent === null, 'body redefined');
        this.contentType = 'text/plain';
        this.bodyContent = textContent;
        return this;
    }
    options(extraOptions: Record<string, string>) {
        assert(this.extraOptions === null, 'options redefined');
        this.extraOptions = extraOptions;
        return this;
    }

    async run() {
        const options: any = {
            // Send credentials in case the API is behind an HTTP auth.
            credentials: 'include',
            ...this.extraOptions,
        };

        if (this.method !== null) {
            options.method = this.method;
        }
        if (this.contentType !== null) {
            options.headers = {
                'Content-Type': this.contentType,
            };
        }
        if (this.bodyContent) {
            options.body = this.bodyContent;
        }

        let response: Response;
        try {
            response = await window.fetch(this.url, options);
        } catch (e) {
            let message = e.message || '?';
            let shortMessage = message;
            if (message?.includes('NetworkError')) {
                message = shortMessage = $t('client.general.network_error');
            }
            throw {
                code: null,
                message,
                shortMessage,
            };
        }

        const contentType = response.headers.get('Content-Type');
        const isJsonResponse = contentType?.includes('json');

        // Do the JSON parsing ourselves. Otherwise, we cannot access the raw
        // text in case of a JSON decode error nor can we only decode if the
        // body is not empty.
        const body = await response.text();

        // TODO: would be nice to better type this
        let bodyOrJson: any;

        if (!isJsonResponse) {
            bodyOrJson = body;
        } else if (!body) {
            bodyOrJson = {};
        } else {
            try {
                bodyOrJson = JSON.parse(body);
            } catch (e) {
                throw {
                    code: null,
                    message: e.message || '?',
                    shortMessage: $t('client.general.json_parse_error'),
                };
            }
        }

        // If the initial response status code wasn't in the 200 family, the
        // JSON describes an error.
        if (!response.ok) {
            if (typeof bodyOrJson === 'string') {
                throw {
                    code: null,
                    message: bodyOrJson || '?',
                    shortMessage: bodyOrJson || '?',
                };
            }

            throw {
                code: bodyOrJson.code,
                message: bodyOrJson.message || '?',
                shortMessage: bodyOrJson.shortMessage || bodyOrJson.message || '?',
            };
        }

        return bodyOrJson;
    }
}

// /api/all
export function init() {
    return new Request('api/all/').options({ cache: 'no-cache' }).run();
}
export function importInstance(data: any, maybePassword?: string) {
    return new Request('api/all')
        .post()
        .json({
            data,
            encrypted: !!maybePassword,
            passphrase: maybePassword,
        })
        .run();
}
export function importOFX(data: string, _maybePassword?: string) {
    return new Request('api/all/import/ofx').post().text(data).run();
}
export function exportInstance(maybePassword?: string) {
    return new Request('api/all/export')
        .post()
        .json({
            encrypted: !!maybePassword,
            passphrase: maybePassword,
        })
        .run();
}

// /api/accesses
export function createAccess(
    vendorId: string,
    customFields: AccessCustomField[],
    customLabel: string | null,
    storeCredentials: boolean,
    userActionFields: FinishUserActionFields | null = null,
    accessId?: number // Needed only when the server sent it back for 2FA.
) {
    const data: Record<string, unknown> = {
        vendorId,
        customLabel,
        fields: customFields,
        storeCredentials,
        // TODO would be nice to separate the access' fields from the user action fields.
        userActionFields,
    };
    if (accessId !== undefined) {
        data.accessId = accessId;
    }
    return new Request('api/accesses').post().json(data).run();
}

export function updateAccess(accessId: number, update: Partial<Access>) {
    const error = hasForbiddenField(update, ['enabled', 'customLabel', 'excludeFromPoll']);
    if (error) {
        return Promise.reject(`Developer error when updating an access: ${error}`);
    }
    return new Request(`api/accesses/${accessId}`).put().json(update).run();
}

export function updateAndFetchAccess(
    accessId: number,
    access: {
        customFields: AccessCustomField[];
        storeCredentials?: boolean;
    },
    userActionFields: FinishUserActionFields | null = null
) {
    const error = hasForbiddenField(access, [
        'login',
        'password',
        'customFields',
        'storeCredentials',
    ]);
    if (error) {
        return Promise.reject(`Developer error when updating an access: ${error}`);
    }
    // Transform the customFields update to the server's format.
    const { customFields, ...rest } = access;
    const data = { fields: customFields, ...rest, userActionFields };
    return new Request(`api/accesses/${accessId}/fetch/accounts`).put().json(data).run();
}

export function getNewAccounts(
    accessId: number,
    userActionFields: FinishUserActionFields | null = null
) {
    let request = new Request(`api/accesses/${accessId}/fetch/accounts`).post();
    if (userActionFields !== null) {
        request = request.json({
            userActionFields,
        });
    }
    return request.run();
}
export function getNewTransactions(
    accessId: number,
    userActionFields: FinishUserActionFields | null = null
) {
    let request = new Request(`api/accesses/${accessId}/fetch/transactions`).post();
    if (userActionFields !== null) {
        request = request.json({
            userActionFields,
        });
    }
    return request.run();
}
export function deleteAccess(accessId: number) {
    return new Request(`api/accesses/${accessId}`).delete().run();
}

export function deleteAccessSession(accessId: number) {
    return new Request(`api/accesses/${accessId}/session`).delete().run();
}

// /api/accounts
export function updateAccount(accountId: number, newFields: Partial<Account>) {
    const error = hasForbiddenField(newFields, [
        'excludeFromBalance',
        'customLabel',
        'balance',
        'gracePeriod',
    ]);
    if (error) {
        return Promise.reject(`Developer error when updating an account: ${error}`);
    }
    return new Request(`api/accounts/${accountId}`).put().json(newFields).run();
}
export function deleteAccount(accountId: number) {
    return new Request(`api/accounts/${accountId}`).delete().run();
}
export async function resyncBalance(
    accountId: number,
    userActionFields: FinishUserActionFields | null = null,
    fields: AccessCustomField[] | null = null
) {
    const body: Record<string, unknown> = {};
    if (userActionFields !== null) {
        body.userActionFields = userActionFields;
    }
    if (fields !== null) {
        body.fields = fields;
    }
    let request = new Request(`api/accounts/${accountId}/resync-balance`).post();
    if (Object.keys(body).length > 0) {
        request = request.json(body);
    }
    return request.run();
}
export async function mergeAccountInto(targetAccountId: number, sourceAccountId: number) {
    return new Request(`api/accounts/${sourceAccountId}/merge-into/${targetAccountId}`).put().run();
}

// /api/transactions
export function createTransaction(tr: PartialTransaction) {
    return new Request('api/transactions').post().json(tr).run();
}
export function updateTransaction(id: number, newTr: PartialTransaction) {
    return new Request(`api/transactions/${id}`).put().json(newTr).run();
}
export function setCategoryForTransaction(transactionId: number, categoryId: number | null) {
    return updateTransaction(transactionId, { categoryId });
}
export function setTypeForTransaction(transactionId: number, type: string) {
    return updateTransaction(transactionId, { type });
}
export function setCustomLabel(transactionId: number, customLabel: string) {
    return updateTransaction(transactionId, { customLabel });
}
export function setTransactionDate(
    transactionId: number,
    date: Date | null,
    budgetDate: Date | null
) {
    return updateTransaction(transactionId, {
        date,
        // Keep debitDate synchronized with the actual date.
        debitDate: date,
        budgetDate,
    });
}
export function setTransactionBudgetDate(transactionId: number, budgetDate: Date | null) {
    return updateTransaction(transactionId, { budgetDate });
}
export function deleteTransaction(opId: number) {
    return new Request(`api/transactions/${opId}`).delete().run();
}
export function mergeTransactions(toKeepId: number, toRemoveId: number) {
    return new Request(`api/transactions/${toKeepId}/mergeWith/${toRemoveId}`).put().run();
}

// /api/categories
export function addCategory(category: Partial<Category>) {
    const error = hasForbiddenOrMissingField(category, ['label', 'color']);
    if (error) {
        return Promise.reject(`Developer error when adding a category: ${error}`);
    }
    return new Request('api/categories').post().json(category).run();
}
export function updateCategory(id: number, category: Partial<Category>) {
    const error = hasForbiddenField(category, ['label', 'color']);
    if (error) {
        return Promise.reject(`Developer error when updating a category: ${error}`);
    }
    return new Request(`api/categories/${id}`).put().json(category).run();
}
export function deleteCategory(categoryId: number, replaceByCategoryId: number | null) {
    return new Request(`api/categories/${categoryId}`).delete().json({ replaceByCategoryId }).run();
}

// /api/budgets
export function fetchBudgets(viewId: number, year: number, month: number) {
    return new Request(`api/budgets/${viewId}/${year}/${month}`).run();
}
export function updateBudget(
    viewId: number,
    categoryId: number,
    year: number,
    month: number,
    fields: Partial<Budget>
) {
    return new Request(`api/budgets/${viewId}/${categoryId}/${year}/${month}`)
        .put()
        .json(fields)
        .run();
}

// /api/alerts
export function createAlert(newAlert: Partial<Alert>) {
    return new Request('api/alerts').post().json(newAlert).run();
}
export function updateAlert(alertId: number, attributes: Partial<Alert>) {
    return new Request(`api/alerts/${alertId}`).put().json(attributes).run();
}
export function deleteAlert(alertId: number) {
    return new Request(`api/alerts/${alertId}`).delete().run();
}

// /api/settings
export function saveSetting(key: string, value: string | null) {
    let normalizedValue: string | null;

    switch (key) {
        case DEFAULT_ACCOUNT_ID:
            normalizedValue = value === null ? DefaultSettings.get(DEFAULT_ACCOUNT_ID)! : value;
            break;

        default:
            normalizedValue = value;
            break;
    }

    return new Request('api/settings').post().json({ key, value: normalizedValue }).run();
}

// /api/instance
export function sendTestEmail(email: string) {
    return new Request('api/instance/test-email').post().json({ email }).run();
}
export function sendTestNotification(appriseUrl: string) {
    return new Request('api/instance/test-notification').post().json({ appriseUrl }).run();
}
export function updateWoob() {
    return new Request('api/instance/woob/').put().run();
}
export function fetchWoobVersion() {
    return new Request('api/instance/woob').run();
}

// /api/logs & /api/demo
export function fetchLogs() {
    return new Request('api/logs').run();
}
export function clearLogs() {
    return new Request('api/logs').delete().run();
}
export function enableDemoMode() {
    return new Request('api/demo').post().run();
}
export function disableDemoMode() {
    return new Request('api/demo').delete().run();
}

// /api/rules
export function loadRules(): Promise<Rule[]> {
    return new Request('api/rules').run();
}
export function createRule(rule: DeepPartial<Rule>): Promise<Rule> {
    return new Request('api/rules').post().json(rule).run();
}
export function updateRule(ruleId: number, newAttr: DeepPartial<Rule>): Promise<Rule> {
    return new Request(`api/rules/${ruleId}`).put().json(newAttr).run();
}
export function swapRulePositions(ruleId: number, otherRuleId: number): Promise<void> {
    return new Request(`api/rules/swap/${ruleId}/${otherRuleId}`).put().run();
}
export function deleteRule(ruleId: number) {
    return new Request(`api/rules/${ruleId}`).delete().run();
}

// /api/recurringTransactions
export function fetchRecurringTransactions(accountId: number) {
    return new Request(`api/recurringTransactions/${accountId}`).run();
}

export function createRecurringTransaction(
    accountId: number,
    recurringTransaction: Partial<RecurringTransaction>
): Promise<RecurringTransaction> {
    return new Request(`api/recurringTransactions/${accountId}`)
        .post()
        .json(recurringTransaction)
        .run();
}

export function updateRecurringTransaction(
    recurringTransaction: RecurringTransaction
): Promise<RecurringTransaction> {
    return new Request(`api/recurringTransactions/${recurringTransaction.id}`)
        .put()
        .json(recurringTransaction)
        .run();
}

export function deleteRecurringTransaction(recurringTransactionId: RecurringTransaction['id']) {
    return new Request(`api/recurringTransactions/${recurringTransactionId}`).delete().run();
}

// /api/batch
export function batch(batchRequest: BatchRequest): Promise<BatchResponse> {
    return new Request('api/batch/').post().json(batchRequest).run();
}

// /api/views
export function createView(newView: Partial<ServerView>) {
    return new Request('api/views').post().json(newView).run();
}
export function updateView(viewId: number, attributes: Partial<ServerView>) {
    return new Request(`api/views/${viewId}`).put().json(attributes).run();
}
export function deleteView(viewId: number) {
    return new Request(`api/views/${viewId}`).delete().run();
}

// /api/duplicates
export function fetchViewDuplicates(viewType: string, viewId: string) {
    return new Request(`api/duplicates/view/${viewType}/${viewId}`).run();
}

export function ignoreDuplicate(transactionId: number, otherTransactionId: number) {
    return new Request('api/duplicates/ignored')
        .post()
        .json({ transactionId, otherTransactionId })
        .run();
}

export function unignoreDuplicate(
    transactionId: number,
    otherTransactionId: number
): Promise<{ isDuplicate: boolean }> {
    return new Request('api/duplicates/ignored')
        .delete()
        .json({ transactionId, otherTransactionId })
        .run();
}
