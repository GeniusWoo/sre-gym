"""SRE Gym Java Analyzer service entry point."""

import logging

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
logger = logging.getLogger("java-analyzer")


def main():
    logger.info("java-analyzer starting")
    # TODO: start gRPC server


if __name__ == "__main__":
    main()
