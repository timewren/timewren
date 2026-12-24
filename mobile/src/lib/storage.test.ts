import { getItem, storage } from './storage';

jest.mock('react-native-mmkv', () => ({
  createMMKV: () => ({ getString: jest.fn(), remove: jest.fn(), set: jest.fn() }),
}));

it.each([' ', '{"id":'])('ignorerer ufuldstændig JSON i MMKV (%s)', (raw) => {
  jest.spyOn(storage, 'getString').mockReturnValue(raw);
  expect(getItem('selection')).toBeNull();
  expect(storage.remove).not.toHaveBeenCalled();
  expect(storage.set).not.toHaveBeenCalled();
});
