"""Loads a few sample fragments into the knowledge index, to try the search before the admin tab exists.

    PYTHONPATH=src/layer/python-common/python AWS_PROFILE=<profile> AWS_REGION=<region> \
      python scripts/seed_knowledge.py <project>-<env> [--clear]

The vector bucket and index are named <project>-<env>-knowledge-vectors and <project>-<env>-knowledge.
The fragments are invented sample text, not a real business.
"""
import argparse
import os

from common.knowledge import BedrockEmbedder, S3VectorsStore, VectorRecord

DOCUMENT = "sample-policies"
FRAGMENTS = [
    ("Horario de atencion", "La tienda atiende de lunes a viernes de 9:00 a 18:00 y los sabados de 10:00 a 14:00. Los domingos y festivos permanece cerrada."),
    ("Despacho a domicilio", "El despacho a domicilio tarda entre 2 y 4 dias habiles en la Region Metropolitana y hasta 7 dias habiles en regiones. Es gratis en compras sobre 50.000 pesos."),
    ("Cambios y devoluciones", "Se aceptan cambios y devoluciones dentro de 30 dias corridos desde la compra, con la boleta y el producto sin uso. Los productos en liquidacion no tienen devolucion."),
    ("Medios de pago", "Se aceptan tarjetas de debito y credito, transferencia bancaria y pago en cuotas sin interes hasta 3 cuotas con tarjetas de credito."),
    ("Garantia", "Todos los productos electronicos tienen garantia de 12 meses por fallas de fabricacion. La garantia no cubre golpes ni humedad."),
]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("prefix", help="<project>-<env>")
    parser.add_argument("--clear", action="store_true", help="delete the sample fragments instead of loading them")
    args = parser.parse_args()
    store = S3VectorsStore(f"{args.prefix}-knowledge-vectors", f"{args.prefix}-knowledge")
    keys = [f"{DOCUMENT}#1#{i}" for i in range(len(FRAGMENTS))]
    if args.clear:
        store.delete(keys)
        print(f"Deleted {len(keys)} fragments")
        return
    embedder = BedrockEmbedder(
        os.environ.get("RAG_EMBEDDING_MODEL_ID", "amazon.titan-embed-text-v2:0"),
        int(os.environ.get("RAG_EMBEDDING_DIMENSION", "1024")),
    )
    store.upsert(
        [
            VectorRecord(key, embedder.embed(f"{title}\n{text}"), {"text": text, "title": title, "source": DOCUMENT})
            for key, (title, text) in zip(keys, FRAGMENTS)
        ]
    )
    print(f"Loaded {len(keys)} fragments")


if __name__ == "__main__":
    main()
