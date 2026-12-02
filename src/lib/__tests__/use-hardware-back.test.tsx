import { render } from "@testing-library/react-native";
import { BackHandler } from "react-native";

import { useHardwareBack } from "../use-hardware-back";

jest.mock("expo-router", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require inside a jest.mock factory
  const { useEffect } = require("react");
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      useEffect(() => effect(), [effect]);
    },
  };
});

type BackListener = Parameters<typeof BackHandler.addEventListener>[1];
const press = (listener: BackListener | undefined) =>
  listener?.({} as Parameters<BackListener>[0]);

function Screen({ handler }: { handler: () => boolean }) {
  useHardwareBack(handler);
  return null;
}

describe("useHardwareBack", () => {
  let listeners: BackListener[];
  let removed: number;

  beforeEach(() => {
    listeners = [];
    removed = 0;
    jest.spyOn(BackHandler, "addEventListener").mockImplementation((_event, listener) => {
      listeners.push(listener);
      return {
        remove: () => {
          removed += 1;
          listeners = listeners.filter((l) => l !== listener);
        },
      };
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it("asks the screen first; true keeps Back on the screen", async () => {
    const handler = jest.fn(() => true);
    await render(<Screen handler={handler} />);
    expect(listeners).toHaveLength(1);
    expect(press(listeners[0])).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("false lets Back do what it always does", async () => {
    await render(<Screen handler={() => false} />);
    expect(press(listeners[0])).toBe(false);
  });

  it("uses the latest handler without listening again", async () => {
    const first = jest.fn(() => false);
    const second = jest.fn(() => true);
    const view = await render(<Screen handler={first} />);
    await view.rerender(<Screen handler={second} />);
    expect(listeners).toHaveLength(1);
    expect(press(listeners[0])).toBe(true);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("stops listening when the screen goes", async () => {
    const view = await render(<Screen handler={() => true} />);
    await view.unmount();
    expect(removed).toBe(1);
    expect(listeners).toHaveLength(0);
  });
});
