import * as React from 'react';
import { Linking, Platform, Share } from 'react-native';
import { cleanup, fireEvent, render, screen, waitFor } from '~/lib/test-utils';
import { AboutScreen } from './about-screen';

const mockShowMessage = jest.fn();
jest.mock('~/lib/api', () => ({
  trpc: { changelog: { getAll: { useQuery: () => ({ data: [], isLoading: false, isError: false }) } } },
}));
jest.mock('~/lib/notify', () => ({
  showMessage: (...args: unknown[]) => mockShowMessage(...args),
  useAnnounceLoaded: () => {},
}));
jest.mock('~/features/server/server-selector', () => ({ ServerSelector: () => null }));

const ANDROID_WEB = 'https://play.google.com/store/apps/details?id=dk.mahoje.timetrack';
let openURL: jest.SpyInstance;
let share: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

describe('bedøm appen', () => {
  it('åbner anmeldelsen i App Store på iOS', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    render(<AboutScreen />);
    fireEvent.press(screen.getByTestId('about-rate'));
    await waitFor(() => expect(openURL).toHaveBeenCalledTimes(1));
    expect(openURL).toHaveBeenCalledWith('itms-apps://apps.apple.com/app/id6812371822?action=write-review');
  });

  it('falder tilbage til websiden, når Google Play ikke er installeret', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    openURL.mockRejectedValueOnce(new Error('no handler'));
    render(<AboutScreen />);
    fireEvent.press(screen.getByTestId('about-rate'));
    await waitFor(() => expect(openURL).toHaveBeenCalledTimes(2));
    expect(openURL.mock.calls).toEqual([['market://details?id=dk.mahoje.timetrack'], [ANDROID_WEB]]);
    expect(mockShowMessage).not.toHaveBeenCalled();
  });

  it('viser en fejl, når ingen af adresserne kan åbnes', async () => {
    openURL.mockRejectedValue(new Error('no handler'));
    render(<AboutScreen />);
    fireEvent.press(screen.getByTestId('about-rate'));
    await waitFor(() => expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'danger' })));
  });
});

describe('del appen', () => {
  it.each([
    ['ios', 'https://apps.apple.com/app/id6812371822'],
    ['android', ANDROID_WEB],
  ] as const)('deler butikslinket på %s', async (os, url) => {
    jest.replaceProperty(Platform, 'OS', os);
    render(<AboutScreen />);
    fireEvent.press(screen.getByTestId('about-share'));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const { message } = share.mock.calls[0][0] as { message: string };
    expect(message).toContain('TimeTrack');
    expect(message.endsWith(url)).toBe(true);
  });
});
