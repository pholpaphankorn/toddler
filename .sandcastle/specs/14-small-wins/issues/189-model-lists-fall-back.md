---
title: A role's model for a provider can be a list, and a stopped model hands its stages to the next
labels: [toddler]
blocked_by: []
parent: 14
status: closed
---
## Parent

[Small wins](../spec.md)

## What to build

`roles.<role>.models.<provider>` accepts a list of model names in preference order, as well as a single name. When a model is stopped by its quota or by a provider usage limit, its stages move to the next model in the list. When every model in a provider's list is stopped, the provider is stopped and the ranking moves on, as it does now. `toddler plan` shows each role's model order and the model in use. The README's "no automatic model substitution" rule is replaced by this behaviour.

## Acceptance criteria

- [ ] A single model name in the config works as it does now.
- [ ] A list of distinct names is accepted for a provider.
- [ ] An empty list, a duplicate name or a non-text name is refused with an error that names the setting.
- [ ] When the first model's quota stops it, its next stage runs on the second model in the list.
- [ ] A model stopped by a provider usage-limit error is not used until its reset time, or for 30 minutes when the CLI gives none.
- [ ] When every model of a provider is stopped, the provider is stopped and the next provider in the ranking is used.
- [ ] `toddler plan` lists each role's models in order and marks the one in use.
- [ ] Tests cover the config cases and the stage choice with the fake agents.
