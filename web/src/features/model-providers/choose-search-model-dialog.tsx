import type { ModelSettings } from "@beliefloop/contracts/http"
import { useState } from "react"
import { useApiMutation } from "@/api/hooks"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { Field, Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { searchChangeFor, searchProviders } from "@/features/model-providers/model-choice"
import { Note } from "@/features/model-providers/outcome-note"
import { useUiStore } from "@/store/ui"

// What Radix needs in place of an empty value.
const OTHER = "-"

export function ChooseSearchModelDialog({ settings, onClose }: { settings: ModelSettings; onClose: () => void }) {
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)
  const update = useApiMutation("updateModelSettings")
  const { embedding } = settings
  const providers = searchProviders(settings)
  const [name, setName] = useState(embedding.provider)
  const [chosen, setChosen] = useState(embedding.model)
  const [typed, setTyped] = useState("")
  const [dimensions, setDimensions] = useState("")
  const provider = settings.providers.find(each => each.name === name)
  // The present one stays among them, also if this version does not know it.
  const models = provider?.embeddingModels.map(({ model }) => model) ?? []
  const known = name === embedding.provider && !models.includes(embedding.model) ? [embedding.model, ...models] : models
  const isServer = provider?.baseUrl === null
  const isTyped = chosen === OTHER
  const isSame = name === embedding.provider && chosen === embedding.model
  const change = isSame ? null : searchChangeFor(settings, name, isTyped ? typed.trim() : chosen, dimensions)

  const chooseProvider = (next: string) => {
    setName(next)
    setChosen(settings.providers.find(each => each.name === next)?.embeddingModels[0]?.model ?? OTHER)
  }
  const save = () => {
    if (!change) return
    update.mutate(
      { body: { expectedVersion: settings.version, ...change } },
      {
        onSuccess: () => {
          showToast("Rebuilding search index in the background")
          onClose()
        },
        onError: error => showErrorToast(error),
      },
    )
  }

  return (
    <Modal
      open
      onOpenChange={open => !open && onClose()}
      title="Choose search model"
      description="Select the model used for semantic Belief search"
      locked={update.isPending}
    >
      <ModalBody className="space-y-4">
        <Field label="Provider" htmlFor="search-provider" hint="Only providers with a valid API key are listed. Add a provider first if it is missing.">
          <Select value={name} onValueChange={chooseProvider} disabled={update.isPending}>
            <SelectTrigger id="search-provider" data-initial="">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {settings.providers
                .filter(each => each.name === embedding.provider || providers.includes(each))
                .map(each => (
                  <SelectItem key={each.name} value={each.name}>
                    {each.label}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Model" htmlFor="search-model">
          <Select value={chosen} onValueChange={setChosen} disabled={update.isPending}>
            <SelectTrigger id="search-model">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {known.map(model => (
                <SelectItem key={model} value={model}>
                  {model}
                </SelectItem>
              ))}
              {!isServer && <SelectItem value={OTHER}>Another model…</SelectItem>}
            </SelectContent>
          </Select>
        </Field>
        {isTyped && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Model ID" htmlFor="search-model-name" required hint="Exact ID as named by the provider.">
              <Input id="search-model-name" value={typed} onChange={event => setTyped(event.target.value)} disabled={update.isPending} />
            </Field>
            <Field
              label="Vector dimensions"
              htmlFor="search-dimensions"
              required={!models.includes(typed.trim())}
              hint="Output vector length from the model's documentation."
            >
              <Input
                id="search-dimensions"
                inputMode="numeric"
                value={dimensions}
                onChange={event => setDimensions(event.target.value.trim())}
                disabled={update.isPending}
              />
            </Field>
          </div>
        )}
        {!isSame && (
          <Note tone="unsure" title="Search index will be rebuilt">
            {isServer
              ? "This server will re-index all Beliefs locally. This is free, but may take a while."
              : `BeliefLoop will send existing Beliefs, new Beliefs, and search queries to ${provider?.label ?? name}. The provider may charge per usage.`}{" "}
            The previous index remains active until the new one is ready.
          </Note>
        )}
      </ModalBody>
      <ModalFooter>
        <Button disabled={!change || update.isPending} onClick={save}>
          {update.isPending ? "Saving…" : "Save & rebuild index"}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
