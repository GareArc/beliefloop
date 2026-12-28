import { SimulatedCore } from "../doubles/cognitive-core"
import { describeCognitiveCore } from "../conformance/cognitive-core"

describeCognitiveCore("SimulatedCore", async () => new SimulatedCore())
