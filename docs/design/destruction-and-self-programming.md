# Destruction, repair, grievance, ecology and self-programming

This layer makes CYMONIA less like a one-way construction demo and more like a causal world.

## Nothing built is automatically permanent

Citizens may damage or dismantle:

- constructed buildings;
- transformed artifacts and ordinary objects;
- timber patches (trees);
- food patches (plants);
- stone, clay and ore patches.

Water is not treated as a destructible object.

Damage has physical resistance derived from material properties, the Citizen's physical capacity and the best tool-like artifact they carry.

When matter is destroyed it is not deleted. It becomes debris or salvage with provenance back to the damaged entity. Careful dismantling leaves more recoverable material than violent destruction.

## Destruction changes society

CYMONIA does not assume private property.

Social consequences instead come from evidence:

- actual repeated use of a structure;
- contribution to its construction;
- holding an object;
- explicit claims;
- direct local dependence on a resource patch.

Destroying something that matters to another Citizen can lower trust and affection, increase fear/stress and create a persistent grievance. Grievances decay slowly rather than disappearing after one tick.

A grievance can later make retaliation, confrontation or destruction more plausible. Repairing a damaged target can partially reduce a grievance.

## Overuse and destruction change ecology

Natural destruction leaves bounded environmental scars. Scars recover slowly and reduce nearby renewable-resource recovery while they remain severe.

Dense construction already reduces renewal through development pressure. This layer adds damage pressure, so land can become materially worse through repeated abuse.

## Repair is material, not cosmetic

Repair consumes a real held material object. Its mass is incorporated into the repaired target, condition improves, and total tracked matter remains conserved.

## Salvage is usable

Debris is a physical object. Citizens can perceive it, pick it up, drop it, transfer it, transform it and reuse it.

This means destruction can create an economy of salvage without inventing value or ownership.

## Citizens can program themselves

Citizens now have bounded persistent in-world programs.

A program is a small declarative behavior graph:

- a trigger;
- a cooldown;
- up to six canonical action steps;
- selectors that resolve only entities the Citizen can know.

Programs can be learned from repeated successful routines or proposed by Workers AI as part of strategic cognition.

## JavaScript workshop

A Citizen can invent a programmable device from a completed plan and half a kilogram of held material. Local cognition composes a program from experience and chooses when to make or use the device. Existing strategic AI can also propose original JavaScript for the same workshop within its existing budget. A device carries its code through checkpoints and changes of possession. The Observer shows the source and run count in the holder's inspector.

The workshop compiles a subset of JavaScript that supports action calls, numeric sensor comparisons and nested `if` and `else` blocks. A device reads the holder's current body, local weather or the device's condition when activated. The selected branch becomes a sequence of in-world actions. The engine resolves targets as each action starts and applies the same knowledge and physical rules as for other Citizen plans.

```javascript
if (world.read("hydration") < 55) {
  world.act("DRINK", "nearest_known_resource", {resourceType: "water"});
} else {
  world.act("GATHER", "nearest_known_resource", {resourceType: "timber"});
}
```

A script can contain up to 1,024 characters and execute up to six commands per path. The compiler checks every branch before fabrication. Scripts run when a Citizen chooses to use the device and call the in-world API through the compiler. Each inventor can create up to four designs. Device use has a two-hour in-world cooldown, with additional time after unsuccessful runs.

That boundary is what makes open-ended behavior compatible with a durable sandbox.

## The rule

A Citizen may decide to destroy, repair, retaliate, salvage or automate a routine.

The decision is theirs.

The consequences are the world's.
