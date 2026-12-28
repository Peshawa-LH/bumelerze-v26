import { leaveScreen } from "../leave-screen";

describe("[PS-8] leaveScreen", () => {
  it("goes back where the person came from", () => {
    const router = { canGoBack: () => true, back: jest.fn(), replace: jest.fn() };
    leaveScreen(router, "/profile");
    expect(router.back).toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("opens the page's parent when there is nothing to go back to (a link, a reload)", () => {
    const router = { canGoBack: () => false, back: jest.fn(), replace: jest.fn() };
    leaveScreen(router, "/profile");
    expect(router.back).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith("/profile");
  });
});
