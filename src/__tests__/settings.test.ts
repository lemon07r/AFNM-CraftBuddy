import {
  DEFAULT_AUTO_CRAFT_POLICY,
  DEFAULT_SETTINGS,
  getSearchConfig,
  getSettings,
  SEARCH_PRESET_BUDGETS,
  loadSettings,
  resetSettings,
  resolveSearchThreadCount,
  saveSettings,
  subscribeSettings,
} from '../settings';
import {
  SEARCH_GOAL_PRIORITY_BIAS_MAX,
  SEARCH_GOAL_PRIORITY_BIAS_MIN,
} from '../utils/searchGoalPriority';

describe('settings search budget', () => {
  const SEARCH_DEFAULTS_RESET_VERSION_KEY =
    'craftbuddy_search_defaults_reset_version';
  const SEARCH_DEFAULTS_RESET_VERSION = '3';
  const DISPLAY_DEFAULTS_RESET_VERSION_KEY =
    'craftbuddy_display_defaults_reset_version';
  const DISPLAY_DEFAULTS_RESET_VERSION = '1';
  let warnSpy: jest.SpyInstance;
  let logSpy: jest.SpyInstance;
  let storageData: Record<string, string>;

  function createStorageMock(): Storage {
    return {
      getItem: (key: string) =>
        Object.prototype.hasOwnProperty.call(storageData, key)
          ? storageData[key]
          : null,
      setItem: (key: string, value: string) => {
        storageData[key] = String(value);
      },
      removeItem: (key: string) => {
        delete storageData[key];
      },
      clear: () => {
        storageData = {};
      },
      key: (index: number) => Object.keys(storageData)[index] ?? null,
      get length() {
        return Object.keys(storageData).length;
      },
    };
  }

  beforeEach(() => {
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    storageData = {};
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: createStorageMock(),
    });
    resetSettings();
  });

  afterEach(() => {
    warnSpy.mockRestore();
    logSpy.mockRestore();
  });

  it('uses the fast preset as the default search budget', () => {
    expect(DEFAULT_SETTINGS.lookaheadDepth).toBe(
      SEARCH_PRESET_BUDGETS.fast.lookaheadDepth,
    );
    expect(DEFAULT_SETTINGS.searchTimeBudgetMs).toBe(
      SEARCH_PRESET_BUDGETS.fast.searchTimeBudgetMs,
    );
    expect(DEFAULT_SETTINGS.searchMaxNodes).toBe(
      SEARCH_PRESET_BUDGETS.fast.searchMaxNodes,
    );
    expect(DEFAULT_SETTINGS.searchBeamWidth).toBe(
      SEARCH_PRESET_BUDGETS.fast.searchBeamWidth,
    );
    expect(DEFAULT_SETTINGS.searchGoalPriorityBias).toBe(0);
    expect(DEFAULT_SETTINGS.maxAlternatives).toBe(1);
    expect(DEFAULT_SETTINGS.preferredAutoModePolicy).toBe(
      DEFAULT_AUTO_CRAFT_POLICY,
    );
    expect(getSearchConfig().timeBudgetMs).toBe(
      SEARCH_PRESET_BUDGETS.fast.searchTimeBudgetMs,
    );
    expect(getSearchConfig().maxNodes).toBe(
      SEARCH_PRESET_BUDGETS.fast.searchMaxNodes,
    );
    expect(getSearchConfig().beamWidth).toBe(
      SEARCH_PRESET_BUDGETS.fast.searchBeamWidth,
    );
    expect(getSearchConfig().goalPriorityBias).toBe(0);
  });

  it.each(['legacy', 'experimental', 'fast-native'])(
    'discards the retired engine selector %s without changing saved preferences',
    (optimizerEngine) => {
      storageData['craftbuddy_settings'] = JSON.stringify({
        optimizerEngine,
        ...SEARCH_PRESET_BUDGETS.balanced,
        compactMode: true,
        perfectionBandGoal: 3,
      });
      storageData[SEARCH_DEFAULTS_RESET_VERSION_KEY] =
        SEARCH_DEFAULTS_RESET_VERSION;
      storageData[DISPLAY_DEFAULTS_RESET_VERSION_KEY] =
        DISPLAY_DEFAULTS_RESET_VERSION;

      const migrated = loadSettings();

      expect(migrated).not.toHaveProperty('optimizerEngine');
      expect(migrated).toMatchObject({
        ...SEARCH_PRESET_BUDGETS.balanced,
        compactMode: true,
        perfectionBandGoal: 3,
      });
      expect(JSON.parse(storageData['craftbuddy_settings'])).not.toHaveProperty(
        'optimizerEngine',
      );
      expect(loadSettings()).toEqual(migrated);
      expect(saveSettings({ panelVisible: false })).not.toHaveProperty(
        'optimizerEngine',
      );
    },
  );

  it.each([
    ['instant', 32, 1250, 400000, 5],
    ['fast', 32, 1500, 500000, 5],
    ['balanced', 48, 2250, 800000, 5],
    ['high_accuracy', 64, 3250, 1300000, 5],
    ['max', 80, 4000, 2000000, 5],
  ] as const)(
    'moves a saved experimental %s budget to the same-named preset',
    (
      presetId,
      lookaheadDepth,
      searchTimeBudgetMs,
      searchMaxNodes,
      searchBeamWidth,
    ) => {
      storageData['craftbuddy_settings'] = JSON.stringify({
        optimizerEngine: 'experimental',
        lookaheadDepth,
        searchTimeBudgetMs,
        searchMaxNodes,
        searchBeamWidth,
      });
      storageData[SEARCH_DEFAULTS_RESET_VERSION_KEY] =
        SEARCH_DEFAULTS_RESET_VERSION;
      storageData[DISPLAY_DEFAULTS_RESET_VERSION_KEY] =
        DISPLAY_DEFAULTS_RESET_VERSION;

      expect(loadSettings()).toMatchObject(SEARCH_PRESET_BUDGETS[presetId]);
    },
  );

  it.each([
    ['instant', 32, 1000, 400000, 5],
    ['fast', 48, 2000, 1000000, 5],
    ['balanced', 64, 4500, 2000000, 5],
    ['high_accuracy', 80, 8000, 3500000, 9],
    ['max', 96, 10000, 5000000, 12],
  ] as const)(
    'moves a saved %s budget from 7.6 to the retuned preset once',
    (
      presetId,
      lookaheadDepth,
      searchTimeBudgetMs,
      searchMaxNodes,
      searchBeamWidth,
    ) => {
      const saved = {
        lookaheadDepth,
        searchTimeBudgetMs,
        searchMaxNodes,
        searchBeamWidth,
      };
      delete storageData['craftbuddy_preset_budget_version'];
      storageData['craftbuddy_settings'] = JSON.stringify({
        ...saved,
        searchGoalPriorityBias: 50,
      });
      storageData[SEARCH_DEFAULTS_RESET_VERSION_KEY] =
        SEARCH_DEFAULTS_RESET_VERSION;
      storageData[DISPLAY_DEFAULTS_RESET_VERSION_KEY] =
        DISPLAY_DEFAULTS_RESET_VERSION;

      const moved = {
        ...SEARCH_PRESET_BUDGETS[presetId],
        searchGoalPriorityBias: 50,
      };
      expect(loadSettings()).toMatchObject(moved);
      expect(loadSettings()).toMatchObject(moved);

      const chosenAgain = { ...saved, searchMaxNodes: 200000 };
      saveSettings(chosenAgain);
      expect(loadSettings()).toMatchObject(chosenAgain);
    },
  );

  it('keeps a custom experimental budget as saved', () => {
    const custom = {
      lookaheadDepth: 40,
      searchTimeBudgetMs: 2250,
      searchMaxNodes: 80000,
      searchBeamWidth: 5,
    };
    storageData['craftbuddy_settings'] = JSON.stringify({
      optimizerEngine: 'experimental',
      ...custom,
    });
    storageData[SEARCH_DEFAULTS_RESET_VERSION_KEY] =
      SEARCH_DEFAULTS_RESET_VERSION;
    storageData[DISPLAY_DEFAULTS_RESET_VERSION_KEY] =
      DISPLAY_DEFAULTS_RESET_VERSION;

    expect(loadSettings()).toMatchObject(custom);
  });

  it('keeps searchThreads at 1 by default and normalizes invalid values', () => {
    expect(loadSettings().searchThreads).toBe(1);

    expect(saveSettings({ searchThreads: 'auto' }).searchThreads).toBe('auto');
    expect(saveSettings({ searchThreads: 4 }).searchThreads).toBe(4);

    storageData['craftbuddy_settings'] = JSON.stringify({ searchThreads: 3 });
    storageData[SEARCH_DEFAULTS_RESET_VERSION_KEY] =
      SEARCH_DEFAULTS_RESET_VERSION;
    storageData[DISPLAY_DEFAULTS_RESET_VERSION_KEY] =
      DISPLAY_DEFAULTS_RESET_VERSION;
    expect(loadSettings().searchThreads).toBe(1);
  });

  it('resolves auto thread count as min(cores - 2, 4), at least 1', () => {
    expect(resolveSearchThreadCount(1, 16)).toBe(1);
    expect(resolveSearchThreadCount(2, 16)).toBe(2);
    expect(resolveSearchThreadCount(4, 16)).toBe(4);
    expect(resolveSearchThreadCount('auto', 16)).toBe(4);
    expect(resolveSearchThreadCount('auto', 6)).toBe(4);
    expect(resolveSearchThreadCount('auto', 4)).toBe(2);
    expect(resolveSearchThreadCount('auto', 2)).toBe(1);
    expect(resolveSearchThreadCount('auto', 1)).toBe(1);
    // Unknown concurrency resolves conservatively to the pre-pool behaviour.
    expect(resolveSearchThreadCount('auto', undefined)).toBe(1);
    expect(resolveSearchThreadCount('auto', NaN)).toBe(1);
  });

  it('clamps search time budget to 100-10000ms', () => {
    saveSettings({ searchTimeBudgetMs: 20000 });
    expect(getSearchConfig().timeBudgetMs).toBe(10000);

    saveSettings({ searchTimeBudgetMs: 1 });
    expect(getSearchConfig().timeBudgetMs).toBe(100);
  });

  it('clamps search max nodes to 1000-200000', () => {
    saveSettings({ searchMaxNodes: 10000000 });
    expect(getSearchConfig().maxNodes).toBe(200000);

    saveSettings({ searchMaxNodes: 100 });
    expect(getSearchConfig().maxNodes).toBe(1000);
  });

  it('clamps goal priority bias to the supported range and step size', () => {
    const clampedHigh = saveSettings({ searchGoalPriorityBias: 170 });
    expect(clampedHigh.searchGoalPriorityBias).toBe(
      SEARCH_GOAL_PRIORITY_BIAS_MAX,
    );

    const clampedLow = saveSettings({ searchGoalPriorityBias: -170 });
    expect(clampedLow.searchGoalPriorityBias).toBe(
      SEARCH_GOAL_PRIORITY_BIAS_MIN,
    );

    const rounded = saveSettings({ searchGoalPriorityBias: 63 });
    expect(rounded.searchGoalPriorityBias).toBe(75);
  });

  it.each([-100, -75, -50, -25, 0, 25, 50, 75, 100])(
    'persists bias slider position %s without changing its displayed value',
    (searchGoalPriorityBias) => {
      expect(
        saveSettings({ searchGoalPriorityBias }).searchGoalPriorityBias,
      ).toBe(searchGoalPriorityBias);
    },
  );

  it('resets stored search budgets to the fast preset once while preserving display prefs', () => {
    saveSettings({
      compactMode: true,
      maxAlternatives: 1,
      lookaheadDepth: 32,
      searchTimeBudgetMs: 1000,
      searchMaxNodes: 400000,
      searchBeamWidth: 8,
      searchGoalPriorityBias: SEARCH_GOAL_PRIORITY_BIAS_MAX,
    });
    storageData[DISPLAY_DEFAULTS_RESET_VERSION_KEY] =
      DISPLAY_DEFAULTS_RESET_VERSION;

    const migrated = loadSettings();

    expect(migrated.lookaheadDepth).toBe(DEFAULT_SETTINGS.lookaheadDepth);
    expect(migrated.searchTimeBudgetMs).toBe(
      DEFAULT_SETTINGS.searchTimeBudgetMs,
    );
    expect(migrated.searchMaxNodes).toBe(DEFAULT_SETTINGS.searchMaxNodes);
    expect(migrated.searchBeamWidth).toBe(DEFAULT_SETTINGS.searchBeamWidth);
    expect(migrated.searchGoalPriorityBias).toBe(
      DEFAULT_SETTINGS.searchGoalPriorityBias,
    );
    expect(migrated.compactMode).toBe(true);
    expect(migrated.maxAlternatives).toBe(1);

    saveSettings({
      lookaheadDepth: 96,
      searchTimeBudgetMs: 10000,
      searchMaxNodes: 200000,
      searchBeamWidth: 12,
      searchGoalPriorityBias: SEARCH_GOAL_PRIORITY_BIAS_MAX,
    });

    const reloaded = loadSettings();
    expect(reloaded.lookaheadDepth).toBe(96);
    expect(reloaded.searchTimeBudgetMs).toBe(10000);
    expect(reloaded.searchMaxNodes).toBe(200000);
    expect(reloaded.searchBeamWidth).toBe(12);
    expect(reloaded.searchGoalPriorityBias).toBe(SEARCH_GOAL_PRIORITY_BIAS_MAX);
  });

  it('migrates the legacy guaranteed-completion toggle to full completion bias', () => {
    storageData['craftbuddy_settings'] = JSON.stringify({
      prioritizeGuaranteedCompletion: true,
    });
    storageData[SEARCH_DEFAULTS_RESET_VERSION_KEY] =
      SEARCH_DEFAULTS_RESET_VERSION;
    storageData[DISPLAY_DEFAULTS_RESET_VERSION_KEY] =
      DISPLAY_DEFAULTS_RESET_VERSION;

    const migrated = loadSettings();

    expect(migrated.searchGoalPriorityBias).toBe(SEARCH_GOAL_PRIORITY_BIAS_MAX);
  });

  it('migrates stored max alternatives above 1 down to 1 once on load', () => {
    storageData['craftbuddy_settings'] = JSON.stringify({
      maxAlternatives: 4,
    });
    storageData[SEARCH_DEFAULTS_RESET_VERSION_KEY] =
      SEARCH_DEFAULTS_RESET_VERSION;

    const migrated = loadSettings();

    expect(migrated.maxAlternatives).toBe(1);
    expect(storageData[DISPLAY_DEFAULTS_RESET_VERSION_KEY]).toBe(
      DISPLAY_DEFAULTS_RESET_VERSION,
    );
    expect(JSON.parse(storageData['craftbuddy_settings']).maxAlternatives).toBe(
      1,
    );
  });

  it('allows max alternatives above 1 after the migration has run', () => {
    storageData['craftbuddy_settings'] = JSON.stringify({
      maxAlternatives: 4,
    });
    storageData[SEARCH_DEFAULTS_RESET_VERSION_KEY] =
      SEARCH_DEFAULTS_RESET_VERSION;

    expect(loadSettings().maxAlternatives).toBe(1);

    const updated = saveSettings({ maxAlternatives: 4 });
    expect(updated.maxAlternatives).toBe(4);

    const reloaded = loadSettings();
    expect(reloaded.maxAlternatives).toBe(4);
  });

  it('persists the preferred auto mode policy', () => {
    const saved = saveSettings({
      preferredAutoModePolicy: 'includeItems',
    });

    expect(saved.preferredAutoModePolicy).toBe('includeItems');

    const reloaded = loadSettings();
    expect(reloaded.preferredAutoModePolicy).toBe('includeItems');
  });

  it('preserves saved plan visibility, step limits and alternative limits', () => {
    const display = {
      showOptimalRotation: false,
      showExpectedFinalState: false,
      maxRotationDisplay: 2,
      maxAlternatives: 4,
    };
    saveSettings(display);
    storageData[SEARCH_DEFAULTS_RESET_VERSION_KEY] =
      SEARCH_DEFAULTS_RESET_VERSION;
    storageData[DISPLAY_DEFAULTS_RESET_VERSION_KEY] =
      DISPLAY_DEFAULTS_RESET_VERSION;
    expect(loadSettings()).toMatchObject(display);
  });

  it.each([0, 1, 2, 3, 4, 5])(
    'accepts %s other actions to list',
    (maxAlternatives) => {
      expect(saveSettings({ maxAlternatives }).maxAlternatives).toBe(
        maxAlternatives,
      );
    },
  );

  it('defaults both ambition band settings to auto', () => {
    const loaded = loadSettings();

    expect(loaded.perfectionBandGoal).toBe(0);
    expect(loaded.completionBandCeiling).toBe(0);
    expect(DEFAULT_SETTINGS.perfectionBandGoal).toBe(0);
    expect(DEFAULT_SETTINGS.completionBandCeiling).toBe(0);
  });

  it('persists and reloads the ambition band settings', () => {
    const saved = saveSettings({
      perfectionBandGoal: 4,
      completionBandCeiling: 2,
    });

    expect(saved.perfectionBandGoal).toBe(4);
    expect(saved.completionBandCeiling).toBe(2);

    // Both are search settings, so a reload only keeps them once the
    // search-defaults reset has already been applied for this version.
    storageData[SEARCH_DEFAULTS_RESET_VERSION_KEY] =
      SEARCH_DEFAULTS_RESET_VERSION;
    storageData[DISPLAY_DEFAULTS_RESET_VERSION_KEY] =
      DISPLAY_DEFAULTS_RESET_VERSION;

    const reloaded = loadSettings();
    expect(reloaded.perfectionBandGoal).toBe(4);
    expect(reloaded.completionBandCeiling).toBe(2);
  });

  it('clamps and rounds out-of-range ambition band settings', () => {
    storageData['craftbuddy_settings'] = JSON.stringify({
      perfectionBandGoal: 99,
      completionBandCeiling: -5,
    });
    storageData[SEARCH_DEFAULTS_RESET_VERSION_KEY] =
      SEARCH_DEFAULTS_RESET_VERSION;
    storageData[DISPLAY_DEFAULTS_RESET_VERSION_KEY] =
      DISPLAY_DEFAULTS_RESET_VERSION;

    const loaded = loadSettings();

    expect(loaded.perfectionBandGoal).toBe(8);
    expect(loaded.completionBandCeiling).toBe(0);
  });

  it('falls back to auto for non-numeric ambition band settings', () => {
    storageData['craftbuddy_settings'] = JSON.stringify({
      perfectionBandGoal: 'lots',
      completionBandCeiling: null,
    });
    storageData[SEARCH_DEFAULTS_RESET_VERSION_KEY] =
      SEARCH_DEFAULTS_RESET_VERSION;
    storageData[DISPLAY_DEFAULTS_RESET_VERSION_KEY] =
      DISPLAY_DEFAULTS_RESET_VERSION;

    const loaded = loadSettings();

    expect(loaded.perfectionBandGoal).toBe(0);
    expect(loaded.completionBandCeiling).toBe(0);
  });

  it('threads the ambition band settings into the search config', () => {
    saveSettings({ perfectionBandGoal: 3, completionBandCeiling: 2 });

    const searchConfig = getSearchConfig();

    expect(searchConfig.perfectionBandGoal).toBe(3);
    expect(searchConfig.completionBandCeiling).toBe(2);
  });

  it.each([
    ['techniquesOnly', 'techniquesOnly'],
    ['techniquesAndFinish', 'allowCraftEnding'],
    ['fullActionSpace', 'includeItems'],
    ['allowCraftEnding', 'allowCraftEnding'],
    ['includeItems', 'includeItems'],
    ['everything_everywhere', DEFAULT_AUTO_CRAFT_POLICY],
    [null, DEFAULT_AUTO_CRAFT_POLICY],
  ])('migrates stored policy %s to %s during load', (stored, expected) => {
    storageData['craftbuddy_settings'] = JSON.stringify({
      preferredAutoModePolicy: stored,
    });
    storageData[SEARCH_DEFAULTS_RESET_VERSION_KEY] =
      SEARCH_DEFAULTS_RESET_VERSION;
    storageData[DISPLAY_DEFAULTS_RESET_VERSION_KEY] =
      DISPLAY_DEFAULTS_RESET_VERSION;

    const loaded = loadSettings();

    expect(loaded.preferredAutoModePolicy).toBe(expected);
  });
});

describe('shared settings subscription', () => {
  beforeEach(() => resetSettings());
  it('publishes one fresh snapshot per committed change, including compact hotkeys', () => {
    const listener = jest.fn();
    const unsubscribe = subscribeSettings(listener);
    const initial = getSettings();
    saveSettings({ compactMode: !initial.compactMode });
    expect(listener).toHaveBeenCalledTimes(1);
    const afterCommit = getSettings();
    expect(afterCommit).not.toBe(initial);
    saveSettings({ compactMode: !afterCommit.compactMode });
    expect(listener).toHaveBeenCalledTimes(2);
    expect(getSettings()).not.toBe(afterCommit);
    expect(getSettings().compactMode).toBe(initial.compactMode);
    unsubscribe();
    saveSettings({ compactMode: true });
    expect(listener).toHaveBeenCalledTimes(2);
  });
  it('preserves both changes from sequential partial settings saves', () => {
    saveSettings({ compactMode: true });
    saveSettings({ showForecastedConditions: false });
    expect(getSettings().compactMode).toBe(true);
    expect(getSettings().showForecastedConditions).toBe(false);
  });
  it('notifies subscribers about load and reset too', () => {
    const listener = jest.fn();
    const unsubscribe = subscribeSettings(listener);
    loadSettings();
    resetSettings();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });
});
