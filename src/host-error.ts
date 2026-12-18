// Owns the host failure that ends the run: raised by the forge, the stage and the runner, and handled by the runner. Leaves what each host failure means to the code that raises it.
export class HostError extends Error {}
