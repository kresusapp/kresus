import throttle from 'lodash.throttle';
import * as React from 'react';
import { Suspense, useCallback, useContext, useEffect, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import {
    HashRouter,
    Link,
    matchPath,
    Navigate,
    type NavigateOptions,
    Route,
    Routes,
    type To,
    useLocation,
    useMatch,
} from 'react-router';
import { ToastContainer } from 'react-toastify';

// Moment.js locales (must be imported from this file to avoid being run in
// nodejs context).
import 'moment/dist/locale/fr';
import 'moment/dist/locale/es';
import 'moment/dist/locale/tr';

import { DEV_ENV, FORCE_DEMO_MODE, WOOB_INSTALLED } from '../shared/instance';
// Components
import About from './components/about';
import Accesses from './components/accesses';
import Budget from './components/budget';
import Categories from './components/categories';
import Dashboard from './components/dashboard';
import { DriverContext, DriverType, getDriver, NoDriver } from './components/drivers';
import { DriverAccount } from './components/drivers/account';
import DuplicatesList from './components/duplicates';
import DemoButton from './components/header/demo-button';
import Menu from './components/menu';
import DropdownMenu from './components/menu/dropdown';
import Onboarding from './components/onboarding';
import WoobInstallIndex from './components/onboarding/woob-readme';
import Overlay, { LoadingMessage } from './components/overlay';
import RecurringTransactions from './components/recurring-transactions/index';
import Reports from './components/reports';
import TransactionRules from './components/rules';
import Settings from './components/settings';
import Transactions from './components/transactions';
import DisplayIf from './components/ui/display-if';
import ErrorReporter from './components/ui/error-reporter';
import Form from './components/ui/form';
import { translate as $t, areWeFunYet, assert, computeIsSmallScreen, debug } from './helpers';
import { useRequiredParams } from './hooks';
// Global variables
import { init, reduxStore, resetGlobalState, useKresusDispatch, useKresusState } from './store';
import * as BanksStore from './store/banks';
import * as DuplicatesStore from './store/duplicates';
import * as InstanceStore from './store/instance';
import * as UiStore from './store/ui';
import * as ViewStore from './store/views';
import URL from './urls';

import 'normalize.css/normalize.css';
import 'font-awesome/css/font-awesome.css';
import 'react-toastify/dist/ReactToastify.css';
import './css/base.css';

// See https://reactrouter.com/api/hooks/useNavigate#return-type-augmentation
declare module 'react-router' {
    interface NavigateFunction {
        (to: To, options?: NavigateOptions): void;
        (delta: number): void;
    }
}

const RESIZE_THROTTLING = 100;

// Lazy-loaded components
const ChartsComp = React.lazy(() => import('./components/charts'));

const Charts = () => {
    return (
        <Suspense fallback={<LoadingMessage message={$t('client.spinner.loading')} />}>
            <ChartsComp />
        </Suspense>
    );
};

const SectionTitle = () => {
    const titleKey = URL.sections.title(useRequiredParams<Record<string, string | undefined>>());
    if (titleKey === null) {
        return null;
    }
    const title = $t(`client.menu.${titleKey}`);
    return <span className="section-title">&nbsp;/&nbsp;{title}</span>;
};

const RedirectIfUnknownAccount = (props: { children: React.ReactNode | React.ReactNode[] }) => {
    const driver = useContext(DriverContext);
    const initialViewId = useKresusState(state => {
        const initialAccountId = BanksStore.getCurrentAccountId(state.banks);
        if (initialAccountId !== null) {
            const view = ViewStore.byAccountId(state.views, initialAccountId);
            if (view) {
                return view.id;
            }
        }

        return null;
    });

    if (driver === NoDriver) {
        return <Navigate to={URL.reports.url(new DriverAccount(initialViewId))} replace={true} />;
    }
    return <>{props.children}</>;
};

const RedirectIfCurrencyView = (props: { children: React.ReactNode | React.ReactNode[] }) => {
    const driver = useContext(DriverContext);

    if (driver.type === DriverType.Currency) {
        return <Navigate to={URL.reports.url(driver)} replace={true} />;
    }
    return <>{props.children}</>;
};

export const RedirectIfNotAccount = (props: { children: React.ReactNode | React.ReactNode[] }) => {
    const driver = useContext(DriverContext);
    const viewHasSeveralAccounts = useKresusState(state => {
        return driver.getAccounts(state).length > 1;
    });

    if (viewHasSeveralAccounts) {
        return <Navigate to={URL.reports.url(driver)} replace={true} />;
    }
    return <>{props.children}</>;
};

// Derives the current driver from the location and provides it through
// DriverContext. This is rendered above both the menu and the content route
// trees so that persistent components (e.g. the menu) which live outside the
// `:driver/:value` route can still read the current driver. As it sits outside
// that route, the params are matched manually with `matchPath` rather than
// `useParams`.
const DriverProvider = (props: { children: React.ReactNode }) => {
    const { pathname } = useLocation();

    const driver = useMemo(() => {
        const viewMatch = matchPath('/view/:driver/:value/*', pathname);
        const driverType = viewMatch?.params.driver ?? DriverType.None;
        const value = viewMatch?.params.value ?? null;
        return getDriver(driverType, value);
    }, [pathname]);

    // Duplicates are lazy-loaded per view so we need to update them whenever the view changes.
    const dispatch = useKresusDispatch();
    const viewType = driver.type;
    const viewId = driver.value;
    const storedViewDescriptor = useKresusState(state => state.duplicates.viewDescriptor);
    useEffect(() => {
        if (viewType === DriverType.None || viewId === null) {
            return;
        }
        const viewDescriptor = { type: viewType, id: viewId };

        // The duplicates of this view are already known (e.g. coming back from a section for which
        // views have no meaning, such as settings): no need to fetch them again.
        if (DuplicatesStore.isSameViewDescriptor(storedViewDescriptor, viewDescriptor)) {
            return;
        }

        void dispatch(DuplicatesStore.updateDuplicatesList(viewDescriptor));
    }, [dispatch, viewType, viewId, storedViewDescriptor]);

    return <DriverContext.Provider value={driver}>{props.children}</DriverContext.Provider>;
};

const View = () => {
    return (
        <Routes>
            <Route
                path="reports"
                element={
                    <RedirectIfUnknownAccount>
                        <Reports />
                    </RedirectIfUnknownAccount>
                }
            />
            <Route
                path="budget"
                element={
                    <RedirectIfCurrencyView>
                        <RedirectIfUnknownAccount>
                            <Budget />
                        </RedirectIfUnknownAccount>
                    </RedirectIfCurrencyView>
                }
            />
            <Route
                path="charts/:subsection?/"
                element={
                    <RedirectIfUnknownAccount>
                        <Charts />
                    </RedirectIfUnknownAccount>
                }
            />
            <Route
                path="duplicates/*"
                element={
                    <RedirectIfUnknownAccount>
                        <DuplicatesList />
                    </RedirectIfUnknownAccount>
                }
            />
            <Route path="transactions/*" element={<Transactions />} />
        </Routes>
    );
};

const Kresus = () => {
    const dispatch = useKresusDispatch();

    const isWoobInstalled = useKresusState(state =>
        InstanceStore.getBool(state.instance, WOOB_INSTALLED)
    );
    const isDevEnv = useKresusState(state => InstanceStore.getBool(state.instance, DEV_ENV));

    if (isDevEnv && !isWoobInstalled) {
        window.alert(
            'Warning: woob is not installed. Being in a DEV environment, you will not be redirected to the readme'
        );
    }

    const initialViewId = useKresusState(state => {
        const initialAccountId = BanksStore.getCurrentAccountId(state.banks);
        if (initialAccountId !== null) {
            const view = ViewStore.byAccountId(state.views, initialAccountId);
            if (view) {
                return view.id;
            }
        }

        return null;
    });
    const forcedDemoMode = useKresusState(state =>
        InstanceStore.getBool(state.instance, FORCE_DEMO_MODE)
    );
    const isSmallScreen = useKresusState(state => UiStore.isSmallScreen(state.ui));

    // biome-ignore lint/correctness/useExhaustiveDependencies: we have a global keydown handler above.
    const handleWindowResize = useCallback(
        throttle(event => {
            const newIsSmallScreen = computeIsSmallScreen(event.target.innerWidth);
            if (newIsSmallScreen !== isSmallScreen) {
                dispatch(UiStore.setIsSmallScreen(newIsSmallScreen));
            }
        }, RESIZE_THROTTLING),
        [dispatch, isSmallScreen]
    );

    const handleToggleMenu = useCallback(() => {
        dispatch(UiStore.toggleMenu());
    }, [dispatch]);

    const handleAutoCloseMenu = useCallback(
        (event: React.MouseEvent) => {
            if (!isSmallScreen) {
                return;
            }

            // Whether the menu should be closed automatically depending on what was clicked.
            if (!(event.target instanceof HTMLElement)) {
                return;
            }

            const shouldCloseMenu = event.target.matches(
                '#content-container, #content-container *, main nav a, main nav a *'
            );

            if (shouldCloseMenu) {
                dispatch(UiStore.toggleMenu(true));
            }
        },
        [dispatch, isSmallScreen]
    );

    useEffect(() => {
        // Remove the loading class on the app element.
        const appElement = document.getElementById('app');
        if (appElement) {
            appElement.classList.remove('before-load');
        }

        window.addEventListener('resize', handleWindowResize);
        return () => {
            window.removeEventListener('resize', handleWindowResize);
        };
    });

    return (
        <ErrorReporter>
            <HashRouter>
                <Routes>
                    <Route
                        path={URL.woobReadme.pattern}
                        element={
                            <DisplayOrRedirectToInitialScreen>
                                <WoobInstallIndex />
                            </DisplayOrRedirectToInitialScreen>
                        }
                    />
                    <Route
                        path="/onboarding/*"
                        element={
                            <DisplayOrRedirectToInitialScreen>
                                <Onboarding />
                            </DisplayOrRedirectToInitialScreen>
                        }
                    />
                    <Route
                        path="/*"
                        element={
                            <DisplayOrRedirectToInitialScreen>
                                <header>
                                    <button
                                        type="button"
                                        className="menu-toggle"
                                        onClick={handleToggleMenu}
                                    >
                                        <span className="fa fa-navicon" />
                                    </button>
                                    <h1>
                                        <Link to={URL.dashboard.url()}>{$t('client.KRESUS')}</Link>
                                    </h1>
                                    <Routes>
                                        <Route
                                            path="/:part1/:part2?/:part3?/:part4?/*"
                                            element={<SectionTitle />}
                                        />
                                    </Routes>

                                    <DisplayIf condition={forcedDemoMode}>
                                        <p className="disable-demo-mode">
                                            {$t('client.demo.forced')}
                                        </p>
                                    </DisplayIf>
                                    <DisplayIf condition={!forcedDemoMode}>
                                        <DemoButton />
                                    </DisplayIf>

                                    <DropdownMenu />
                                </header>

                                <DriverProvider>
                                    {/* biome-ignore lint/a11y/useKeyWithClickEvents: TODO: re-check */}
                                    <main onClick={handleAutoCloseMenu}>
                                        <Routes>
                                            <Route path="/*" element={<Menu />} />
                                        </Routes>
                                        <div id="content-container">
                                            <div className="content">
                                                <Routes>
                                                    <Route
                                                        path={`${URL.view.pattern}/*`}
                                                        element={<View />}
                                                    />
                                                    <Route
                                                        path="/settings/*"
                                                        element={<Settings />}
                                                    />
                                                    <Route
                                                        path={`${URL.categories.pattern}/*`}
                                                        element={<Categories />}
                                                    />
                                                    <Route
                                                        path={URL.about.pattern}
                                                        element={<About />}
                                                    />
                                                    <Route
                                                        path={`${URL.accesses.pattern}/*`}
                                                        element={<Accesses />}
                                                    />
                                                    <Route
                                                        path={URL.dashboard.pattern}
                                                        element={<Dashboard />}
                                                    />
                                                    <Route
                                                        path={`${URL.rules.pattern}/*`}
                                                        element={<TransactionRules />}
                                                    />
                                                    <Route
                                                        path={`${URL.recurringTransactions.pattern}/*`}
                                                        element={<RecurringTransactions />}
                                                    />
                                                    <Route
                                                        path="*"
                                                        element={
                                                            <Navigate
                                                                to={URL.reports.url(
                                                                    new DriverAccount(initialViewId)
                                                                )}
                                                                replace={true}
                                                            />
                                                        }
                                                    />
                                                </Routes>
                                            </div>
                                        </div>
                                    </main>
                                </DriverProvider>
                            </DisplayOrRedirectToInitialScreen>
                        }
                    />
                </Routes>

                <ToastContainer />
                <Overlay />
            </HashRouter>
        </ErrorReporter>
    );
};

interface AreWeFunYetProps {
    yearKey: string;
}

const AreWeFunYet = (props: AreWeFunYetProps) => {
    const { yearKey: key } = props;
    const handleFunLinkClick = useCallback(() => {
        if (window.localStorage) {
            window.localStorage.setItem(key, 'true');
        }
    }, [key]);

    // Note: we use "#home" in the backlink, to make sure there is a redirection if we already
    // are on "#". "#home" does not exist as a route per se, but will be redirected to the root
    // page by default.

    return (
        <Form className="content">
            <p>
                <Link className="backlink" to="/home" onClick={handleFunLinkClick}>
                    <span className="fa fa-chevron-left" />
                    <span className="link">{$t('client.fun.back')}</span>
                </Link>
            </p>

            <div>
                {$t('client.fun.message')
                    .split('\n')
                    .map((line, idx) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: Don't bother me for something silly :P
                        <p key={idx}>{line}</p>
                    ))}
            </div>

            <Form.Toolbar>
                <a
                    className="btn"
                    href="https://liberapay.com/Kresus"
                    target="_blank"
                    onClick={handleFunLinkClick}
                    rel="noopener noreferrer"
                >
                    {$t('client.fun.cancel')}
                </a>

                <a
                    className="btn primary"
                    href="https://www.youtube.com/watch?v=dQw4w9WgXcQ&pp=ygUIcmlja3JvbGw%3D"
                    target="_blank"
                    onClick={handleFunLinkClick}
                    rel="noopener noreferrer"
                >
                    {$t('client.fun.confirm')}
                </a>
            </Form.Toolbar>
        </Form>
    );
};

const DisplayOrRedirectToInitialScreen = (props: {
    children: React.ReactNode | React.ReactNode[];
}) => {
    const hasAccess = useKresusState(state => BanksStore.getAccessIds(state.banks).length > 0);
    const isWoobInstalled = useKresusState(state =>
        InstanceStore.getBool(state.instance, WOOB_INSTALLED)
    );
    const isDevEnv = useKresusState(state => InstanceStore.getBool(state.instance, DEV_ENV));

    const displayWoobReadme = useMatch(URL.woobReadme.pattern);
    const displayOnboarding = useMatch(URL.onboarding.pattern);

    if (!isWoobInstalled && !isDevEnv) {
        if (!displayWoobReadme) {
            return <Navigate to={URL.woobReadme.url()} replace={true} />;
        }
    } else if (!hasAccess) {
        if (!displayOnboarding) {
            return <Navigate to={URL.onboarding.url()} replace={true} />;
        }
    } else if (displayWoobReadme || displayOnboarding) {
        return <Navigate to="/" replace={true} />;
    }

    const areWeFunYetYearKey = `arewefunyet-${new Date().getFullYear()}`;
    if (areWeFunYet() && !window.localStorage.getItem(areWeFunYetYearKey)) {
        return <AreWeFunYet yearKey={areWeFunYetYearKey} />;
    }

    return <>{props.children}</>;
};

export default async function runKresus() {
    try {
        const initialState = await init();

        // Reset the redux state.
        reduxStore.dispatch(resetGlobalState(initialState));

        const appElement = document.getElementById('app');
        assert(appElement !== null, 'well, good luck :-)');

        createRoot(appElement).render(
            // Pass the Redux store as context to the rest of the app.
            <Provider store={reduxStore}>
                <Kresus />
            </Provider>
        );
    } catch (err) {
        let errMessage = '';
        if (err) {
            debug(err);
            errMessage = `\n${err.shortMessage || JSON.stringify(err)}`;
        }
        window.alert(`Error when starting the app:${errMessage}\nCheck the console.`);
    }
}
