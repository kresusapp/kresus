import type * as React from 'react';
import { useCallback, useState } from 'react';
import { DEV_ENV, EMAILS_ENABLED } from '../../../shared/instance';
import { EMAIL_RECIPIENT } from '../../../shared/settings';
import { translate as $t, assert, notify, noValueFoundMessage } from '../../helpers';
import { useFirstSyncError } from '../../hooks';
import type { AccessCustomField, Bank } from '../../models';
import { useKresusDispatch, useKresusState } from '../../store';
import * as BanksStore from '../../store/banks';
import * as CategoriesStore from '../../store/categories';
import * as InstanceStore from '../../store/instance';
import * as SettingsStore from '../../store/settings';
import { BackLink, Form, Switch } from '../ui';
import DisplayIf from '../ui/display-if';
import FuzzyOrNativeSelect from '../ui/fuzzy-or-native-select';
import TextInput from '../ui/text-input';
import CustomBankField from './custom-bank-field';

export type CustomFieldMap = Record<string, string | null>;

export const renderCustomFields = (
    bankDesc: Bank | null,
    customFieldValues: CustomFieldMap | null,
    handleChange: (name: string, value: string | null) => void
) => {
    if (!bankDesc?.customFields.length) {
        return null;
    }
    assert(customFieldValues !== null, 'must have customFieldValues if bankDesc has custom fields');
    return bankDesc.customFields.map(field => (
        <CustomBankField
            key={field.name}
            onChange={handleChange}
            field={field}
            value={customFieldValues[field.name]}
        />
    ));
};

export const areCustomFieldsValid = (bankDesc: Bank, customFieldValues: CustomFieldMap | null) => {
    if (!bankDesc.customFields.length) {
        return true;
    }
    assert(customFieldValues !== null, 'must have customFieldValues if bankDesc has custom fields');
    for (const fieldDesc of bankDesc.customFields) {
        if (!fieldDesc.optional && customFieldValues[fieldDesc.name] === null) {
            return false;
        }
    }
    return true;
};

// Some banks have a 'login' field and some others 'username'. The woob provider
// passes both anyway but on the client-side only a 'username' field is possible.
export const isLoginField = (name: string) => name === 'login' || name === 'username';

export const customFieldsContainCredentials = (customFieldValues: CustomFieldMap) => {
    return (
        Object.entries(customFieldValues).some(([name, value]) => isLoginField(name) && !!value) &&
        !!customFieldValues.password
    );
};

export function bankCustomFieldsMapBuilder(bankDesc: Bank): CustomFieldMap | null {
    let newFields: CustomFieldMap | null = null;
    if (bankDesc.customFields.length) {
        // Set initial custom fields values.
        newFields = {};

        for (const field of bankDesc.customFields) {
            const { name } = field;

            if (field.optional) {
                // Optional fields don't need to be pre-set.
                newFields[name] = null;
                continue;
            }

            if (field.type === 'select') {
                if (typeof field.default !== 'undefined') {
                    // An explicit default value is defined: use it.
                    newFields[name] = field.default;
                    continue;
                }

                // Select the first value by default.
                newFields[name] = field.values[0].value;
                continue;
            }

            // Otherwise it's a text/password field.
            newFields[name] = null;
        }
    }

    return newFields;
}

const NewAccessForm = (props: {
    backUrl: string;
    backText: string;
    formTitle: string;
    isOnboarding?: boolean;
    forcedBankUuid?: string;
    disableAlertsCreation?: boolean;
    customBankTitle?: string;
    onSubmitSuccess?: () => void;
}) => {
    const banks = useKresusState(state => BanksStore.allActiveStaticBanks(state.banks));
    const emailEnabled = useKresusState(state =>
        InstanceStore.getBool(state.instance, EMAILS_ENABLED)
    );
    const stateEmailRecipient = useKresusState(state =>
        SettingsStore.get(state.settings, EMAIL_RECIPIENT)
    );
    const isDevEnv = useKresusState(state => InstanceStore.getBool(state.instance, DEV_ENV));

    const isOnboarding = props.isOnboarding || false;
    const forcedBank = props.forcedBankUuid
        ? banks.find(bank => bank.uuid === props.forcedBankUuid) || null
        : null;

    const [bankDesc, setBankDescData] = useState<Bank | null>(forcedBank || null);

    const [mustCreateDefaultAlerts, setCreateDefaultAlerts] = useState(false);
    const [mustCreateDefaultCategories, setCreateDefaultCategories] = useState(isOnboarding);
    const [storeCredentials, setStoreCredentials] = useState(true);
    const [customLabel, setCustomLabel] = useState<string | null>(null);
    const [customFields, setCustomFields] = useState<CustomFieldMap | null>(
        forcedBank ? bankCustomFieldsMapBuilder(forcedBank) : null
    );

    const [isEmailValid, setIsEmailValid] = useState(!!stateEmailRecipient);
    const [emailRecipient, setEmailRecipient] = useState(stateEmailRecipient);

    const noCredentials = bankDesc ? bankDesc.noCredentials : false;

    const dispatch = useKresusDispatch();
    const createAccess = useCallback(
        async (arrayCustomFields: AccessCustomField[]) => {
            assert(bankDesc !== null, 'bank descriptor must be set');

            if (!bankDesc.noCredentials) {
                assert(
                    arrayCustomFields.some(f => isLoginField(f.name) && !!f.value),
                    'login or username must be set'
                );
                assert(
                    arrayCustomFields.some(f => f.name === 'password' && !!f.value),
                    'password must be set'
                );
            }

            return await dispatch(
                BanksStore.createAccess({
                    uuid: bankDesc.uuid,
                    fields: arrayCustomFields,
                    customLabel,
                    shouldCreateDefaultAlerts: mustCreateDefaultAlerts,
                    storeCredentials,
                })
            ).unwrap();
        },
        [dispatch, bankDesc, customLabel, mustCreateDefaultAlerts, storeCredentials]
    );

    const saveEmail = useCallback(
        async () => await dispatch(SettingsStore.set(EMAIL_RECIPIENT, emailRecipient)).unwrap(),
        [dispatch, emailRecipient]
    );

    const createDefaultCategories = useCallback(
        () => dispatch(CategoriesStore.createDefault()),
        [dispatch]
    );

    const handleChangeBank = useCallback(
        (uuid: string | null) => {
            let newBankDesc = null;
            let newFields: CustomFieldMap | null = null;

            if (uuid !== null) {
                newBankDesc = banks.find(bank => bank.uuid === uuid);
                assert(
                    typeof newBankDesc !== 'undefined',
                    "didn't find bank corresponding to selected uuid"
                );

                newFields = bankCustomFieldsMapBuilder(newBankDesc);
            }

            setBankDescData(newBankDesc);
            setCustomFields(newFields);
        },
        [banks]
    );

    const isFormValid = useCallback(() => {
        if (!bankDesc) {
            return false;
        }
        if (mustCreateDefaultAlerts && !isEmailValid) {
            return false;
        }
        return (
            areCustomFieldsValid(bankDesc, customFields) &&
            (noCredentials ||
                (customFields !== null && customFieldsContainCredentials(customFields)))
        );
    }, [bankDesc, mustCreateDefaultAlerts, isEmailValid, noCredentials, customFields]);

    const handleChangeEmail = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
        setEmailRecipient(event.target.value);
        setIsEmailValid(event.target.validity.valid);
    }, []);

    const handleChangeCustomField = useCallback(
        (name: string, value: string | null) => {
            assert(customFields !== null, 'custom fields must be preset to an object');
            assert(
                typeof customFields[name] !== 'undefined',
                'all custom fields must have an initial value'
            );
            // Make sure to create a copy to trigger a re-render.
            setCustomFields({
                ...customFields,
                [name]: value,
            });
        },
        [customFields]
    );

    const { onSubmitSuccess } = props;
    const handleSubmit = useFirstSyncError(
        useCallback(async () => {
            assert(isFormValid(), 'form must be valid for submit');
            assert(bankDesc !== null, 'true because of the above');

            const arrayCustomFields = bankDesc.customFields
                .map(field => {
                    assert(
                        customFields !== null,
                        'handleChangeBank implies a custom fields object'
                    );
                    const value = customFields[field.name];
                    assert(
                        !!value || (typeof field.optional !== 'undefined' && field.optional),
                        'null value for a required custom field'
                    );
                    return {
                        name: field.name,
                        type: field.type,
                        value,
                    };
                })
                // Filter out optional values not set to any value, to not increase
                // database load.
                .filter(field => field.value !== null);

            if (mustCreateDefaultAlerts && emailRecipient) {
                await saveEmail();
            }

            // Create access.
            const res = await createAccess(arrayCustomFields);
            if (res && Array.isArray(res.errors) && res.errors.length) {
                notify.error(
                    $t('client.sync.partial_errors', {
                        errors: res.errors.map((err: string) => `”${err}”`).join(', '),
                    })
                );
            }

            // Create default categories if requested.
            if (mustCreateDefaultCategories) {
                await createDefaultCategories();
            }

            if (onSubmitSuccess) {
                onSubmitSuccess();
            }
        }, [
            bankDesc,
            createAccess,
            createDefaultCategories,
            customFields,
            emailRecipient,
            isFormValid,
            mustCreateDefaultAlerts,
            mustCreateDefaultCategories,
            onSubmitSuccess,
            saveEmail,
        ])
    ) as any as (...args: any[]) => Promise<void>;

    const bankOptions = banks
        .filter(bank => {
            // Ignore demo bank as it is available from a dedicated screen.
            if (bank.uuid === 'demo') {
                return false;
            }

            // Ignore fake bank in production environment.
            if (!isDevEnv && bank.uuid === 'fakewoobbank') {
                return false;
            }

            return true;
        })
        .map(bank => ({
            value: bank.uuid,
            label: bank.name,
        }));

    return (
        <Form center={true} onSubmit={handleSubmit}>
            <BackLink to={props.backUrl}>{props.backText}</BackLink>

            <h3>{props.formTitle}</h3>

            <DisplayIf condition={!forcedBank}>
                <Form.Input id="bank-combobox" label={$t('client.accountwizard.bank')}>
                    <FuzzyOrNativeSelect
                        className="form-element-block"
                        clearable={true}
                        noOptionsMessage={noValueFoundMessage}
                        onChange={handleChangeBank}
                        options={bankOptions}
                        placeholder={$t('client.general.select')}
                        required={true}
                        value={(bankDesc && bankDesc.uuid) || ''}
                    />
                </Form.Input>
            </DisplayIf>

            <Form.Input
                id="custom-label-text"
                label={$t('client.settings.custom_label')}
                optional={true}
            >
                <TextInput onChange={setCustomLabel} initialValue={props.customBankTitle || ''} />
            </Form.Input>

            {renderCustomFields(bankDesc, customFields, handleChangeCustomField)}

            <DisplayIf condition={isOnboarding}>
                <Form.Input
                    inline={true}
                    id="default-categories-switch"
                    label={$t('client.accountwizard.default_categories')}
                    help={$t('client.accountwizard.default_categories_desc')}
                >
                    <Switch
                        ariaLabel={$t('client.accountwizard.default_categories')}
                        checked={mustCreateDefaultCategories}
                        onChange={setCreateDefaultCategories}
                    />
                </Form.Input>
            </DisplayIf>

            <DisplayIf condition={emailEnabled && !props.disableAlertsCreation}>
                <Form.Input
                    inline={true}
                    id="default-alerts"
                    label={$t('client.accountwizard.default_alerts')}
                    help={$t('client.accountwizard.default_alerts_desc')}
                >
                    <Switch
                        ariaLabel={$t('client.accountwizard.default_alerts')}
                        checked={mustCreateDefaultAlerts}
                        onChange={setCreateDefaultAlerts}
                    />
                </Form.Input>

                <DisplayIf condition={mustCreateDefaultAlerts}>
                    <Form.Input id="email" label={$t('client.settings.emails.send_to')}>
                        <input
                            type="email"
                            className="form-element-block check-validity"
                            id="email"
                            placeholder="me@example.com"
                            value={emailRecipient}
                            onChange={handleChangeEmail}
                            required={true}
                        />
                    </Form.Input>
                </DisplayIf>
            </DisplayIf>

            <DisplayIf condition={!noCredentials}>
                <Form.Input
                    inline={true}
                    id="store-credentials"
                    label={$t('client.accountwizard.store_credentials')}
                    help={$t('client.accountwizard.store_credentials_desc')}
                >
                    <Switch
                        ariaLabel={$t('client.accountwizard.store_credentials')}
                        checked={storeCredentials}
                        onChange={setStoreCredentials}
                    />
                </Form.Input>
            </DisplayIf>

            <input
                type="submit"
                className="btn primary"
                value={$t('client.accountwizard.add_bank_button')}
                disabled={!isFormValid()}
            />
        </Form>
    );
};

NewAccessForm.displayName = 'NewAccessForm';

export default NewAccessForm;
