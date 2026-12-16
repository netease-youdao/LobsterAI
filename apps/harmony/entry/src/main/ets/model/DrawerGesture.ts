export function shouldOpenDrawer(width: number, wasOpen: boolean, offset: number, velocity: number): boolean {
  if (width <= 0) {
    return false;
  }
  if (Math.abs(velocity) >= 450) {
    return velocity > 0;
  }
  return (wasOpen ? width : 0) + offset > width / 2;
}
