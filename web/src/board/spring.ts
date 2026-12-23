/** Moves a number to its target with some bounce. */
export class Spring {
  velocity = 0;
  target: number;
  constructor(public value: number, private readonly pull = 170, private readonly drag = 18) { this.target = value; }
  step(dt: number, calm: boolean): void {
    if (calm) { this.value = this.target; this.velocity = 0; return; }
    this.velocity += ((this.target - this.value) * this.pull - this.velocity * this.drag) * dt;
    this.value += this.velocity * dt;
  }
  get resting(): boolean { return Math.abs(this.velocity) < 0.01 && Math.abs(this.target - this.value) < 0.002; }
}
